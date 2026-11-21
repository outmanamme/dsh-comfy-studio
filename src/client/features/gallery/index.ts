// gallery 域 barrel（M4-B2）。
// GALLERY_CANVAS_KEY 施工图归 shared/constants.ts（存储键单源），这里只做同名转出；
// 其余 GALLERY_* 常量（排序/范围/来源/关联状态的键与标签）不是 __internals 成员，
// 留在 model.ts 供 B4 的面板接线使用。

export { GalleryCell } from './GalleryCell.ts';
export { GalleryPanel } from './GalleryPanel.ts';
export { filterGalleryItems, galleryHaystack } from './model.ts';
export { GALLERY_CANVAS_KEY } from '../../shared/constants.ts';
