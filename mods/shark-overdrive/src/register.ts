import type { PluginOptions, ThemeSetArgs, On } from 'claude-code'
import { ACCENT, AMBER, CORAL } from './ui/palette'
import { facts } from './features/session-facts'
import { registerSettings, startSettings } from './features/settings/register'
import { registerDiagrams } from './features/diagrams/register'
import { registerReader, startReader } from './features/reader/register'
import { registerBoard, startBoard } from './features/board/register'
import { parseSections } from './model/board'
import { refreshBoardIfOpen } from './features/board/open'
import { makeColors } from './make-colors.js'
import { operatorMarked, watchMarker } from './features/status/operator'
import { registerStatus, type StatusLineMode } from './features/status/register'
import { registerAgents } from './features/agents/register'


// shark-overdrive: the Claude Code layer over the portable shark kit.
// This module: the desktop theme, the status line (mode, context, model, cost),
// spinner and turn-end words, working-rule tips, the operator mode (read from the kit's marker), and the
// agent counts. The side panel is board-pane.tsx; the settings pane is
// settings-pane.tsx.

const { theme, problems } = makeColors({
  label: 'Shark deep water',
  roles: { accent: ACCENT, danger: CORAL, success: '#4f9a6a', warning: AMBER, pro: '#7a6bc4' },
  light: {
    gray: {
      anchors: {
        'surface-0': '#e6ebec',
        'surface-1': '#edf1f1',
        'surface-2': '#f4f7f7',
        'text-primary': '#0b2832',
        'text-secondary': '#2e4a52',
        'text-muted': '#4f656b',
      },
    },
  },
  dark: {
    gray: {
      anchors: {
        'surface-0': '#0b1c22',
        'surface-1': '#10242b',
        'surface-2': '#152c34',
        'surface-3': '#1a333c',
        'text-primary': '#dce5e1',
        'text-secondary': '#c5d0cb',
        'text-muted': '#a1aaa6',
      },
    },
  },
})

const LOOK: ThemeSetArgs = { colors: theme }


// The user's settings (plugin.json `userConfig`; settings.json `pluginConfigs`).
// A change reloads the module, so each hook is registered only when it is on.
const config = (options: PluginOptions) => {
  const bool = (key: string, fallback: boolean) => (typeof options[key] === 'boolean' ? (options[key] as boolean) : fallback)
  const pick = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
    const value = options[key]
    return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback
  }
  return {
    statusLine: pick<StatusLineMode>('statusLine', ['shark', 'shark+command', 'command'], 'shark'),
    spinnerVerbs: bool('spinnerVerbs', true),
    tips: bool('tips', true),
    theme: pick('theme', ['deep-water', 'off'] as const, 'deep-water'),
    panesOnStartup: bool('panesOnStartup', false),
    dockSections: typeof options.dockSections === 'string' ? options.dockSections : 'session,health,waiting',
    icons: pick('icons', ['nerd', 'plain'] as const, 'nerd'),
    renderDiagrams: bool('renderDiagrams', true),
    reader: pick('reader', ['auto', 'typeset', 'text'] as const, 'auto'),
    readerShowFiles: bool('readerShowFiles', true),
    layout: pick('layout', ['auto', 'compact', 'wide', 'mini'] as const, 'auto'),
  }
}

export function register(on: On, options: PluginOptions) {
  const cfg = config(options)
  registerSettings(on, options)
  if (cfg.renderDiagrams) registerDiagrams(on, cfg.icons)
  registerReader(on, cfg.icons, cfg.reader, cfg.readerShowFiles)
  registerBoard(on, cfg.layout, cfg.panesOnStartup, parseSections(cfg.dockSections), cfg.icons)

  on('session.start', async ($, e, next) => {
    try {
      if (cfg.theme === 'deep-water') {
        const unpainted = problems.find(line => line.startsWith("Desktop won't paint"))
        if (unpainted !== undefined) {
          $.ui.toast(`shark-overdrive: ${unpainted}`)
        }
        await $.theme.set(LOOK)
      } else {
        // The user set the theme off in the settings: that is the ask to clear it.
        await $.theme.clear()
      }
    } catch (error) {
      $.ui.log(`shark-overdrive: theme not set: ${String(error)}`)
    }
    await startSettings($)
    await startBoard($)
    await startReader($, cfg.readerShowFiles)
    // A reload, a resume or a new session (/clear) reads the marker again; a manual /shark:operator holds for its session.
    facts.operatorOn = facts.manualOperator === await $.session.id() || await operatorMarked($)
    watchMarker($)
    // A reload keeps the stored state but not the timers: an open pane reads the grade again, or "grading…" would stay.
    void refreshBoardIfOpen($)
    $.ui.invalidate('ui.render')
    return next(e)
  })

  registerStatus(on, cfg)
  registerAgents(on)
}
