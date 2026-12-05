// @ts-check
/**
 * Holds one track handle for the tests. Usage: node host.mjs <ffmpeg> <ffplay> <source>.
 * The track is live. The host prints `ready` on stdout and then waits to be killed.
 */
import { startTrack } from '../backend.mjs'

const [ffmpeg, ffplay, source] = process.argv.slice(2)
startTrack({ bins: { ffmpeg, ffplay }, source, isLive: true, volume: 100, onEnd: () => process.exit(1) })
console.log('ready')
setInterval(() => {}, 1 << 30)
