import { rgbOf } from './colour'

/** Gives the SGR truecolour escape for a `#rrggbb` colour. */
export const sgr = (hex: string) => `\x1b[38;2;${rgbOf(hex).join(';')}m`
/** The SGR escape that clears each style. */
export const RESET = '\x1b[0m'
