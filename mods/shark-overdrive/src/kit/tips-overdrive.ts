import type { TipEntry } from './tip-pick'

/** The tips of the shark-overdrive add-on, shown after the kit tips: they name commands that only the add-on has. */
export const OVERDRIVE_TIPS: readonly TipEntry[] = [
  { id: 'shark.c05', category: 'overdrive', priority: 1, cooldownSessions: 0, text: "Need uninterrupted time away? Enable away mode with `/shark-presence away`." },
  { id: 'shark.c07', category: 'overdrive', priority: 1, cooldownSessions: 0, text: "Back at your desk? Run `/shark-presence off` to disable away mode." },
  { id: 'shark.o01', category: 'overdrive', priority: 0, cooldownSessions: 0, text: "Want to see your session at a glance? Run `/shark-pane` to open the board with tasks, agents, decisions and engineering status." },
  { id: 'shark.o02', category: 'overdrive', priority: 0, cooldownSessions: 0, text: "Your Shark board has configurable sections, icons and layout. Use `/shark-settings` to explore the available settings." },
  { id: 'shark.o03', category: 'overdrive', priority: 0, cooldownSessions: 0, text: "Need to inspect a Markdown document? Use `/shark-read` to open it in Shark's document reader." },
  { id: 'shark.o04', category: 'overdrive', priority: 0, cooldownSessions: 0, text: "Working with documents containing diagrams? Shark Overdrive can render document diagrams automatically." },
  { id: 'shark.o05', category: 'overdrive', priority: 0, cooldownSessions: 0, text: "Want to work with requests from Slack? Start with `/shark-overdrive:setup-slack` for the guided setup." },
  { id: 'shark.o06', category: 'overdrive', priority: 0, cooldownSessions: 0, text: "Shark Overdrive supports standby mode for Slack requests. Configure your presence with `/shark-presence`." },
  { id: 'shark.o07', category: 'overdrive', priority: 0, cooldownSessions: 0, text: "Want to adjust your Shark experience? Use `/shark-settings` to open the settings pane or update individual settings." },
]
