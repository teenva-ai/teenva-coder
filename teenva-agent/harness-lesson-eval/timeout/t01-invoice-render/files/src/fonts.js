const FAMILIES = ['Inter', 'Inter Bold', 'Noto Sans CJK', 'Noto Emoji'];

export async function loadFonts(assets) {
  const fonts = [];
  for (const family of FAMILIES) {
    fonts.push(await assets.font(family));
  }
  return fonts;
}
