const FAMILIES = ['Inter', 'Inter Bold', 'Noto Sans CJK', 'Noto Emoji'];

export async function loadFonts(assets) {
  return Promise.all(FAMILIES.map(family => assets.font(family)));
}
