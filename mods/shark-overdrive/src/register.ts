import type { PluginOptions, ThemeSetArgs, On } from 'claude-code'
import { ACCENT, AMBER, CORAL } from './ui/palette'
import { facts } from './features/session-facts'
import { registerSettings, startSettings } from './features/settings/register'
import { registerDiagrams } from './features/diagrams/register'
import { registerReader, startReader } from './features/reader/register'
import { registerBoard, startBoard } from './features/board/register'
import { registerGitWatch } from './features/board/git-watch'
import { registerTasks, startTasks } from './features/board/tasks'
import { parseSections } from './model/board'
import { FIELDS, parallelOf, valueOf } from './model/settings'
import { refreshBoardIfOpen } from './features/board/open'
import { makeColors } from './make-colors.js'
import { operatorMarked, watchMarker } from './features/status/operator'
import { registerStatus, startTips, type StatusLineMode } from './features/status/register'
import { registerAgents } from './features/agents/register'
import { registerAway, startAway } from './features/away/register'
import { registerSlack, startSlack } from './features/slack/register'
import { registerMusic, registerMusicOff, startMusic } from './features/music/register'

/**
 * Registers the shark-overdrive features: the desktop theme, the status line, the spinner words, the tips,
 * the operator mode and the agent counts, with the settings, diagram, reader and board features.
 */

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

export const config = (options: PluginOptions) => {
  const value = (key: string) => valueOf(FIELDS.find(field => field.key === key)!, options[key])
  return {
    statusLine: value('statusLine') as StatusLineMode,
    spinnerVerbs: value('spinnerVerbs') as boolean,
    tips: value('tips') as boolean,
    theme: value('theme') as 'deep-water' | 'off',
    panesOnStartup: value('panesOnStartup') as boolean,
    dockSections: value('dockSections') as string,
    icons: value('icons') as 'nerd' | 'plain',
    renderDiagrams: value('renderDiagrams') as boolean,
    reader: value('reader') as 'auto' | 'typeset' | 'text',
    readerShowFiles: value('readerShowFiles') as boolean,
    layout: value('layout') as 'auto' | 'compact' | 'wide' | 'mini',
    music: value('music') as boolean,
    musicPlaylist: value('musicPlaylist') as string,
    musicCache: value('musicCache') as 'off' | '50' | '100' | '200',
    musicView: value('musicView') as 'full' | 'compact',
    awayJudgeModel: value('awayJudgeModel') as string,
    slack: value('slack') as boolean,
    slackOwner: value('slackOwner') as string,
    slackChannels: value('slackChannels') as string,
    slackAllow: value('slackAllow') as string,
    slackApprovers: value('slackApprovers') as string,
    slackParallel: parallelOf(options.slackParallel),
    slackTriageSkills: value('slackTriageSkills') as string,
  }
}

export function register(on: On, options: PluginOptions) {
  const cfg = config(options)
  registerSettings(on, options)
  if (cfg.renderDiagrams) registerDiagrams(on, cfg.icons)
  registerReader(on, cfg.icons, cfg.reader, cfg.readerShowFiles)
  if (cfg.music) registerMusic(on, cfg.musicPlaylist, cfg.musicCache)
  else registerMusicOff(on)
  registerTasks(on)
  registerGitWatch(on)
  registerBoard(on, { layout: cfg.layout, openAtStart: cfg.panesOnStartup, order: parseSections(cfg.dockSections), icons: cfg.icons, reader: cfg.reader, musicView: cfg.musicView })

  on('session.start', async ($, e, next) => {
    try {
      if (cfg.theme === 'deep-water') {
        const unpainted = problems.find(line => line.startsWith("Desktop won't paint"))
        if (unpainted !== undefined) {
          $.ui.toast(`shark-overdrive: ${unpainted}`)
        }
        await $.theme.set(LOOK)
      } else {
        await $.theme.clear()
      }
    } catch (error) {
      $.ui.log(`shark-overdrive: theme not set: ${String(error)}`)
    }
    await startSettings($)
    await startBoard($)
    await startReader($, cfg.readerShowFiles)
    await startTasks($)
    await startTips($)
    await startMusic($, e.isInteractive)
    await startAway($)
    if (options.slackParallel !== undefined && parallelOf(options.slackParallel) !== options.slackParallel) $.ui.log('shark-overdrive: slackParallel must be 1 or more', { to: 'debug' })
    await startSlack($)
    facts.operatorOn = facts.manualOperator === await $.session.id() || await operatorMarked($)
    watchMarker($)
    void refreshBoardIfOpen($)
    $.ui.invalidate('ui.render')
    return next(e)
  })

  registerStatus(on, cfg)
  registerAgents(on)
  registerSlack(on, { ...cfg, judgeModel: cfg.awayJudgeModel })
  registerAway(on, cfg.awayJudgeModel)
}
