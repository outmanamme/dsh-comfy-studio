/**
 * 工作流 / 配方的删除：库条目、只存在于配方里的图（recipe-base）、单份配方。
 *
 * 单独一层而不是塞进 index.js：这里只依赖 comfy.js 的库读写与 recipes.js 的配方读写，
 * 不碰插件入口（host 注册、HTTP 路由），所以脚本能直接 import 它对临时 DSH_HOME 跑断言。
 *
 * 磁盘布局见 recipes.js：配方按 workflowSig（结构签名）归属到工作流，删本体就该连配方一起删，
 * 否则配方变成没有归属的孤儿——还能运行，但树里再也挂不回去。
 */
import { ComfyError, STATE_DIR, deleteLibrary, libraryFileOf, listLibrary, readLibrary } from './comfy.js';
import { clearTombstone, writeTombstone } from './deletion.js';
import { deleteRecipe, deleteRecipesBySignature, recipeFilePath, recipeIdsBySignature, workflowSignature } from './recipes.js';

/**
 * 删工作流：库条目连库文件一起删，挂在它下面的配方（= 它的下一级）默认跟着删。
 *
 * - 库条目（wf-xxx）：先删配方，全部删干净了再删库文件；
 * - 只存在于配方里的图（id 为 wf-<签名> 或裸签名）：没有库文件，删的就是那组配方；
 * - 模板不在这里删——那是磁盘上的只读来源，走 template/delete。
 *
 * options.recipes === 'keep' 时只删工作流本体，配方留在磁盘上（失去归属，仍能直接运行）。
 *
 * 失败语义：有一份配方删不掉就**不删库文件**，返回 partial —— 否则会留下「本体没了、配方还在」的
 * 半删状态（树里立刻冒出一条 recipe-base 行），用户还以为已经清干净了。修掉占用再重试即可（幂等）。
 *
 * @returns {{id: string, signature: string, workflowDeleted: boolean, partial: boolean, recipes: object,
 *   siblingsRemaining: number, sharedWith: Array<{id: string, name: string}>, recipeNames: string[], message: string}}
 */
export function deleteWorkflowWithRecipes(id, options = {}) {
  const wanted = typeof id === 'string' ? id.trim() : '';
  if (wanted === '') throw new ComfyError('需要 id：要删哪个工作流', 400);
  const keepRecipes = options.recipes === 'keep';
  // 签名一律按小写比：wf-<签名> 可能从别处复制粘贴过来，大小写混写不该变成 404。
  const bare = wanted.replace(/^wf-/i, '').toLowerCase();

  // 先定签名：删配方要靠它，而库条目只有读完文件才知道自己的签名。
  // 先查库再认签名：库 id 也可能是 12 位十六进制，按形状先判签名会误跳过库文件。
  let signature = '';
  let fromLibrary = false;
  try {
    const entry = readLibrary(wanted);
    const workflow = entry.workflow !== null && typeof entry.workflow === 'object' ? entry.workflow : {};
    // 空图算不出有意义的签名（workflowSignature({}) 是个常量），拿它去匹配会误删同名空图配方。
    signature = Object.keys(workflow).length === 0 ? '' : workflowSignature(workflow);
    fromLibrary = true;
  } catch (error) {
    if (!(error instanceof ComfyError) || error.status !== 404) throw error;
    if (!/^[0-9a-f]{12}$/.test(bare)) {
      throw new ComfyError(`找不到工作流 ${wanted}：库里没有这个 id，也不像结构签名`, 404);
    }
    signature = bare;
  }

  // removeRecipe 是测试钩子（默认 deleteRecipe）：真实文件系统挡不住 Node 的 unlink，
  // 「删一半失败」只能靠注入来验证失败回执。
  const removeRecipe = typeof options.removeRecipe === 'function' ? options.removeRecipe : deleteRecipe;
  const recipes = keepRecipes
    ? { requested: 'keep', ids: recipeIdsBySignature(signature).map((item) => item.id), removed: [], failed: [] }
    : { requested: 'delete', ...deleteRecipesBySignature(signature, removeRecipe) };

  // 半删比不删更糟：留库文件，把失败项原样交出去。
  if (recipes.failed.length > 0) {
    const failedIds = recipes.failed.map((item) => item.id).join(', ');
    const sharedWith = siblingLibraryEntries(signature, fromLibrary ? wanted : '');
    return {
      id: wanted,
      signature,
      workflowDeleted: false,
      partial: true,
      recipes,
      sharedWith,
      recipeNames: removedRecipeNames(recipes),
      // 本体还在，同签名条目数就是 sharedWith 的长度：写死 0 会和同一份回执里的明细自相矛盾。
      siblingsRemaining: sharedWith.length,
      message: `${recipes.failed.length} 份配方删不掉（${failedIds}）；`
        + (fromLibrary ? '工作流本体已保留' : '这张图只存在于配方里，没有本体需要保留')
        + '，修掉占用后重试即可'
        + (recipes.removed.length > 0 ? `（本次已删 ${recipes.removed.length} 份）` : ''),
    };
  }

  if (fromLibrary) {
    // 配方已经删完了，只剩最后一步删库文件。先把清单落盘：崩在这一步的话，
    // 下次启动的重放会把它删掉，而不是留下一个「配方没了、本体还在」的孤儿。
    const tombstone = writeTombstone(STATE_DIR, {
      kind: 'workflow',
      id: wanted,
      promptId: wanted,
      files: [libraryFileOf(wanted)],
      slots: [],
    });
    deleteLibrary(wanted);
    if (tombstone !== '') clearTombstone(STATE_DIR, wanted);
  } else if (recipes.ids.length === 0) {
    // keep + recipe-base 走到这里说明签名下一份配方都没有：既没有本体也没有配方，确实没东西可删。
    throw new ComfyError(`找不到工作流 ${wanted}：库里没有这个 id，签名 ${signature} 下也没有配方`, 404);
  }

  // 同一张图（同签名）可能有不止一个库条目，而配方只按签名归属、分不到条目：
  // 删掉的是整组配方，回执里必须说清楚还剩几个条目，否则用户不会发现别的条目也失去了配方。
  const sharedWith = siblingLibraryEntries(signature, fromLibrary ? wanted : '');
  const siblingsRemaining = sharedWith.length;
  const recipeNames = removedRecipeNames(recipes);
  const removedCount = recipes.removed.length;
  // 四个象限分开写：keep 时一个字节都没删，说「已删除」就是假回执（reviewer N1）。
  // 先算主体再拼后缀：条件表达式的优先级低于 +，不包括号的话后缀只会挂到最后一个分支上。
  const head = fromLibrary
    ? (keepRecipes
      ? `已删除工作流 ${wanted}；保留 ${recipes.ids.length} 份配方`
      : `已删除工作流 ${wanted}，同时删除 ${removedCount} 份配方`)
    : (keepRecipes
      ? `${wanted} 只存在于配方里，没有独立本体可删；${recipes.ids.length} 份配方全部保留（要删这组配方请用 recipes:"delete"）`
      : `已删除工作流图 ${wanted}（只存在于配方里），同时删除 ${removedCount} 份配方`);
  const tail = siblingsRemaining > 0
    ? `；注意：同一张图还有 ${siblingsRemaining} 个库条目，配方按签名归属、分不到条目，`
      + (keepRecipes ? '它们的配方同样保留' : '它们挂的配方也已一起删除')
    : '';
  const message = head + tail;
  return {
    id: wanted, signature, workflowDeleted: fromLibrary, partial: false, recipes, siblingsRemaining, sharedWith, recipeNames, message,
  };
}

/**
 * 同一签名下的其他库条目（刚删掉的那条已不在磁盘上，excludeId 只是保险）。
 * 返回明细而不只是数量：配方按签名归属，删一条会连坐别的条目挂的配方，
 * 回执必须能点名「还有谁在共用这批配方」，只给个数字用户看不出影响面。
 * 读不出来的条目跳过：一条坏文件不该让删除回执整体失败。
 */
/** 真删掉的配方名（去重去空）：两个分支都要用，别各写一遍表达式。 */
function removedRecipeNames(recipes) {
  return [...new Set((recipes?.removed ?? []).map((item) => item.name).filter((name) => typeof name === 'string' && name !== ''))];
}

function siblingLibraryEntries(signature, excludeId) {
  if (typeof signature !== 'string' || signature === '') return [];
  const siblings = [];
  for (const entry of listLibrary()) {
    if (excludeId !== '' && entry.id === excludeId) continue;
    try {
      const workflow = readLibrary(entry.id).workflow;
      if (workflow === null || typeof workflow !== 'object' || Object.keys(workflow).length === 0) continue;
      if (workflowSignature(workflow) === signature) siblings.push({ id: entry.id, name: entry.name });
    } catch { /* 坏条目跳过 */ }
  }
  return siblings;
}

/** 删单份配方；不存在的 id 一律 404（配方层 deleteRecipe 的口径）。 */
export function deleteOneRecipe(id) {
  // 与工作流删除同一套两阶段：先落清单再 unlink，成功后清清单。
  // 配方是单文件，清单的意义在于「最后一次删除崩在中途」时由启动重放收尾；
  // 路径只有配方层知道，所以先问 recipeFilePath，再让 deleteRecipe 走它自己的 404 口径。
  const hit = recipeFilePath(id);
  if (hit === null) return { ...deleteRecipe(id), message: '' };
  const tombstone = writeTombstone(STATE_DIR, {
    kind: 'recipe',
    id: hit.id,
    promptId: hit.id,
    files: [hit.file],
    slots: [],
  });
  const removed = deleteRecipe(id);
  if (tombstone !== '') clearTombstone(STATE_DIR, hit.id);
  return { ...removed, message: `已删除配方 ${removed.id}（${removed.kind}）` };
}
