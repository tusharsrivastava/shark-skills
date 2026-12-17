---
name: handoff
description: Records and prunes the handoff file, the state that carries between sessions. Use at the end of a session, before a context reset, or when the user asks to record or prune the handoff. For where things stand now, use shark:status.
---

# Handoff file

The handoff file holds what a new session needs and cannot find by looking: what to do next, what waits on the
user, known defects that are not fixed yet, open decisions, and gotchas that are not fixed at their site yet.

**Where the file is:** the path in the project `AGENTS.md`, section `## Docs layout` (key: handoff file). Default:
`HANDOFF.md` at the repository root. If `## Docs layout` is missing, use the default and tell the user once that
they can add the path to `AGENTS.md`. This skill calls the file "the handoff file".

Everything else has a home already:

- the code and the commits;
- `AGENTS.md` (working rules);
- the decisions log (gaps between the spec and the code, and how the team resolved them: `## Docs layout`);
- the spec (what the system must do) and the handbook (how the code does it);
- a skill or an agent file of the project;
- a plan file.

A copy of these in the handoff file is a **cache**, and a cache becomes stale.

## The decisions store

The questions that wait on the user, the defaults taken for the user to confirm, and the decisions taken live in
one committed file: `.shark/decisions.jsonl` at the repository root. It is append-only JSON lines. Write it **only**
with the script next to this skill, never by hand:

```bash
D="${CLAUDE_PLUGIN_ROOT:-<directory of this skill>/../..}/skills/handoff/scripts/decisions.mjs"
node "$D" ask --question "<the question>" --option "<a>" --option "<b>" --recommend "<a, and why>" --scope <area>
node "$D" ask --question "<the default you build on>" --default          # taken by default, owner to confirm
node "$D" answer <id> --answer "<the user's answer>"                      # the user answered
node "$D" decide --question "<what>" --answer "<the decision>" [--supersedes <id>]
node "$D" withdraw <id> --reason "<why it no longer matters>"
node "$D" list --open                                                     # what waits on the user
node "$D" questions --json                                                # the open entries as [{ id, text, isDefault, recommend? }]
node "$D" render                                                          # Markdown for people
```

- **Ask:** each question that you put to the user in a reply also goes to the store with `ask`, with your
  recommendation. Say its id in the reply. The shark-overdrive side pane shows the open entries.
- **Answer:** when the user answers (in words, or with the side pane line "Answer to decision <id>"), record it
  with `answer` before you act on it. Then put the answer where it acts (spec, plan, code, `AGENTS.md`).
- **Change a decision:** `decide --supersedes <old id>`. The old line stays; the script shows the link both ways.
  An answered question never takes a second answer. If two branches still answer one question, the first answer counts,
  a superseded entry stays superseded, and `list` prints the later one as a conflict.
- The first write marks the file `merge=union` in `.gitattributes`, so two branches that both append merge
  cleanly. Commit the store with the work that the decision changes.

## The task store

The Next, Queue and Backlog items live in one committed file: `.shark/tasks.jsonl` at the repository root
(D-20261202-e9eb). It is append-only JSON lines, like the decisions store. Write it **only** with the script next to
this skill:

```bash
T="${CLAUDE_PLUGIN_ROOT:-<directory of this skill>/../..}/skills/handoff/scripts/tasks.mjs"
node "$T" add --list next --title "<what>" --path <file or folder that finishes it> --ref <decision id> [--top]
node "$T" add --list queue --title "<name>" --detail "<the failure>" --path <where>   # a Queue item needs its failure
node "$T" add --list backlog --title "<name>" --detail "<the wish>"
node "$T" start <id>                                                                  # before the work on it
node "$T" stop <id> --reason "<why the work pauses>"                                  # stays in Next
node "$T" close <id> --reason "<why it is done>" --commit <sha>                      # done
node "$T" drop <id> --reason "<why it no longer matters>"                             # dropped by the owner
node "$T" edit <id> --detail "<new text>"        node "$T" move <id> --list next --top
node "$T" list --open                            node "$T" render                    # Markdown for people
node "$T" judge <id> --release blocks|later --reason "<why>" [--by owner]            # a missing feature or not
```

- **Paths:** give each item the files or folders whose change finishes it, and the decision ids that it waits on.
  Before a commit, the shark hook `stale-checks` compares them with the committed files and the added lines. When the
  commit touches an open item and the store is not in the commit, it refuses the first try and names the items: close
  each one that the commit finishes and stage the store, or run the commit again when none is done.
- **Start an item before you work on it** (D-20261216-56cc): `start <id>` moves a Next, Queue or Backlog item to the
  top of Next and marks it started; the side pane shows each started item as current. A `close` of an item that was
  never started writes the start line first. With shark-overdrive, the tools `task_start`, `task_stop`, `task_close`
  and `task_list` run the same script, and the pane runs `start` when the user picks an item.
- **Close, never delete:** a `close` line keeps the reason and the commit. The code-health grade counts the open Queue
  items; the side pane shows the open Next items as Todo and the Backlog.
- A project with no store keeps its items in the handoff file sections, as before.
- **Judge each open Todo item for the release** (the ship status, D-20261203-e2ee, D-20261217-5d38). The Backlog
  never blocks the release; move an item to Todo to count it. `blocks`: the release
  is not ready for users without it. `later`: it can come in a later release. Give the reason in one line. An item
  that no one judged counts as a missing feature. Judge a new item when you add it, and judge each item that
  `health.mjs ship --json` lists in `missingItems` with no judgement. The owner's judgement (`--by owner`) wins over
  yours; never judge again an item that the owner judged.

**Do not copy the state of the repository.** git holds the commit, the branch, the distance to the remote, a
clean or changed tree, and the worktrees, and git is never stale. A new session gets them with `git status -sb`,
`git log -1 --oneline`, and `git worktree list`. Write a git fact only when its *reason* is not in git, for
example "the refactor on branch `x` stops at step 3, on purpose". Then it is a normal entry in Next or Backlog,
with an exit. The same applies to results that a command gives again: a test count, a gate result, a file count.

If nobody prunes the file, it fills with **sediment**: old layers that nobody dares to delete, until they hide
the live items. The cure: every entry has an **exit**, a condition that removes it from the file, and a place
where it goes.

**Budget: 2,000 words** (`wc -w <handoff file>`). If the file is over the budget, prune it before you record.

## Sections

Use these sections, in this order. Each entry is one to three lines. A Queue or Backlog entry starts with a short
bold name (about 40 characters), then the failure or the wish. Put longer detail in a plan file, and let the entry
point to it.

| Section | Holds | Exit |
|---|---|---|
| Header line | `Last edited: <YYYY-MM-DD HH:MM> <time zone>`, nothing else. The local time of the edit, written before the commit | Write it again at each edit |
| Start here | Session start steps that `AGENTS.md` does not give | `AGENTS.md` or a skill now gives the step: delete |
| Next | One line: `tasks.mjs list --open` (the items live in the task store). The one thing to do first, then five more at most | Done: `close` with the reason and the commit |
| Waiting on the user | One line: `decisions.mjs list --open` (the questions live in the decisions store, not here) | Never: the store holds the questions and their answers |
| Queue | In the task store (`--list queue`). Known defects only, each with its failure: what, where, the failure. A defect is a Queue line when an ordinary session can meet it (name the real use or the real command) and the result is wrong with nothing that tells the LLM. A hidden counted failure is always a Queue line. It stays until it is fixed. Next can point to it in one line | Fixed: `close`. A dated item ("on or after ...") is due: Next points to it, and it stays here |
| Backlog | In the task store (`--list backlog`). Features and enhancements that are not done yet, each with the wish. The grade never counts them | Built: `close`; dropped by the owner: `drop` |
| Recently merged | Merges that the user has not tried by hand yet, one entry for each merge, with its commit range | The user's test round covered it, or 14 days passed: delete; `git log` holds it |
| Direction | Pointers to the plans and to the stage status in the build plan | A plan is finished: its row says so in one word |
| Left open on purpose | Decisions parked on purpose, and known limits that are no Queue line (found by attack, or the LLM is told), each with the condition that opens it again. Never scored | Opened again and decided: the answer goes where it acts; delete |
| Cost time once | Gotchas whose fix is not at the site yet | **Promoted** to where it applies (a guard or a test at the site, an `AGENTS.md` rule, a handbook pitfall, a skill, or a memory): delete |

## Record

Add or change one entry. This usually happens at the end of a turn.

1. **Search first.** `grep` the file, and `tasks.mjs list --open` for an item, for the subject of the entry. If an entry exists, update it in place. The
   same item twice is one item.
2. **Put it in its section**, by the table above, in one to three lines. If it needs more detail, write the
   detail in a plan file, and let the entry name the file.
3. **Close what this work finished.** Each entry that the work completed, answered, or fixed leaves now, by its
   exit.
4. **Update the header line** to the current local time (`date '+%Y-%m-%d %H:%M %Z'`), before the commit.
5. **Check the budget.** If the file is over 2,000 words, do the Prune procedure now.

Done when the entry is in one place only, no finished item stays, and the file is within the budget.

## Prune

Do a full pass when the file is over the budget, when you write it again for a session restart, or when the user
asks.

1. **Measure.** Write down the word count.
2. **Test each entry** against these conditions, in this order. The first condition that applies decides:
   - **Done**: the commit, code, or file that it asks for exists (check with `git log`, `grep`, `ls`). Delete
     it.
   - **Derivable**: the repository says it already (the code, `AGENTS.md`, the decisions log, the handbook, the
     frontmatter of a skill, a plan file). Delete it, or replace it with a pointer of one line when the fact is
     hard to find.
   - **Duplicate**: another entry has the same meaning. Merge it into the entry in the better place.
   - **Promotable**: a gotcha or a rule that belongs where it applies. Write it there, then delete it here.
   - **Overlong**: more than three lines. Move the detail to a plan file. Keep a pointer of one line.
   - **Stale**: it names a file, a flag, a sha, a count, or a date that is not true now. Verify it, then correct
     it or delete it.
   - **Misplaced**: a Queue item with no failure is a wish: move it to Backlog. A Queue item that no ordinary session
     meets, or that tells the LLM, is a limit: move it to Left open on purpose, and write "found by attack" or the
     real use.
   - **Live**: it is still true, still necessary, and nowhere else. Keep it.
3. **Keep each open item somewhere.** Never delete an unanswered user question, an unfixed defect, or a parked
   decision without a new home. It stays here, or the entry that points to its new home stays.
4. **Write the header line again** with the current local time, before the commit.

Done when you tested each entry, the file is within the budget, and you can find each open item from before the
pass.

## Report

Give one line to the user: the words before to after, then the counts by exit (deleted as done, deleted as
derivable, merged, promoted with the place of each promotion, moved to plans, corrected). Commit the promotions
that changed a tracked file through `shark:commit-blocks`, together with the handoff file change.
