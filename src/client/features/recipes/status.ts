// 生成中的按钮文案（M4-B3）。逐字迁自 client.js 3691-3702。
// recipe/run 是一次阻塞的 POST，拿不到 promptId 可跟，所以只能按队列快照说：
// 有任务在跑 →「生成中 · N 秒」；只有排队 →「已排队 · N 秒」；都没动 →「已排队…」。
export function generateStatusText(elapsedSeconds: any, snapshot: any) {
  const seconds = Math.max(0, Math.floor(Number(elapsedSeconds)) || 0);
  const running = snapshot && Array.isArray(snapshot.running) ? snapshot.running.length : 0;
  const pending = snapshot && Array.isArray(snapshot.pending) ? snapshot.pending.length : 0;
  if (running > 0) return '生成中 · ' + seconds + ' 秒';
  if (pending > 0) return '已排队 · ' + seconds + ' 秒';
  return seconds > 0 ? '生成中 · ' + seconds + ' 秒' : '已排队…';
}
