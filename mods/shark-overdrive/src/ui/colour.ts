/** Gives the red, green and blue channels (0 to 255) of a `#rrggbb` colour. */
export const rgbOf = (hex: string): [number, number, number] => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
]

/** The WCAG relative luminance (0 to 1) of a `#rrggbb` colour. */
const luminanceOf = (hex: string) => {
  const [r, g, b] = rgbOf(hex).map(c => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0)
}

/** Black or white: the text colour with the higher contrast on a `#rrggbb` background. */
export const readableOn = (hex: string) => {
  const l = luminanceOf(hex)
  return (l + 0.05) / 0.05 >= 1.05 / (l + 0.05) ? '#000000' : '#ffffff'
}
