// Terminal colour by SGR truecolour; StatusLine text may hold SGR styles.
export const sgr = (hex: string) =>
  `\x1b[38;2;${parseInt(hex.slice(1, 3), 16)};${parseInt(hex.slice(3, 5), 16)};${parseInt(hex.slice(5, 7), 16)}m`
export const RESET = '\x1b[0m'
