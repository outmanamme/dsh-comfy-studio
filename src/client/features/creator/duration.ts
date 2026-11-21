// 视频时长的帧网格提示（M4-B3）。逐字迁自 client.js 2312-2327。
// framesForSeconds 的唯一实现在 shared/constants.ts（B0 已落），这里只做同名 re-export：
// 帧数公式与服务端 recipe-h3.js 必须永远同源，绝不能出现第二份实现。
import {
  DURATION_GRID_HINT, H3_MAX_FRAMES, H3_MAX_SECONDS, H3_MIN_SECONDS, framesForSeconds,
} from '../../shared/constants.ts';

export { framesForSeconds } from '../../shared/constants.ts';

/** duration_seconds 的即时提示：常显帧网格；越界（<1 或 >15）标红并说明不会被自动截断。 */
export function durationHint(value: any) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds)) return { text: DURATION_GRID_HINT, bad: false };
  if (seconds < H3_MIN_SECONDS) {
    return { text: '当前 ' + seconds + ' 秒低于 ' + H3_MIN_SECONDS + ' 秒下限，改到 1–15 秒；' + DURATION_GRID_HINT, bad: true };
  }
  const frames = framesForSeconds(seconds);
  if (seconds > H3_MAX_SECONDS || frames > H3_MAX_FRAMES) {
    return {
      text: '当前 ' + seconds + ' 秒 = ' + frames + ' 帧，超过 ' + H3_MAX_SECONDS + ' 秒 / ' + H3_MAX_FRAMES
        + ' 帧上限：不会自动截断，请改小或拆分镜头。' + DURATION_GRID_HINT,
      bad: true,
    };
  }
  return { text: '当前 ' + seconds + ' 秒 = ' + frames + ' 帧 · ' + DURATION_GRID_HINT, bad: false };
}
