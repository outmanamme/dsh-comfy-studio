/**
 * 端口类型色（client.js 48-55）。
 *
 * 只做「类型名 → CSS 变量」映射：真正的色值在 styles 的 --cfs-type-* 令牌里，
 * 所以主题切换时这里不需要重算，换一层 var 就够。
 */
export const TYPE_COLOR: Record<string, string> = {
  MODEL:'var(--cfs-type-model)', CLIP:'var(--cfs-type-clip)', VAE:'var(--cfs-type-vae)',
  CLIP_VISION:'var(--cfs-type-clip-vision)', CONDITIONING:'var(--cfs-type-conditioning)',
  LATENT:'var(--cfs-type-latent)', IMAGE:'var(--cfs-type-image)', MASK:'var(--cfs-type-mask)',
  CONTROL_NET:'var(--cfs-type-control-net)', AUDIO:'var(--cfs-type-audio)', VIDEO:'var(--cfs-type-video)',
  NOISE:'var(--cfs-type-noise)', GUIDER:'var(--cfs-type-guider)', SAMPLER:'var(--cfs-type-sampler)',
  SIGMAS:'var(--cfs-type-sigmas)',
};
