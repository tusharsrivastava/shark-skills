# PR pointer

The PR pointer tells `shark:review` how this user reads a pull request and answers it, on this repository. It is a
file of the user, not of the project: `.shark/local/` is not in git. Two users of one repository can use two different
tools, and one user can use a different tool for each repository of a workspace.

## Where it is

`pr-pointer.mjs resolve --repo <repository> [--workspace <folder>]` reads the first file that exists:

1. `<repository>/.shark/local/pr.md`
2. `<workspace>/.shark/local/pr.md`. The workspace is `--workspace`, or the nearest folder above the repository
   whose project file has `## Repositories`. Give `--workspace` for a repository that is outside the workspace folder.
3. The default: `via manual`, `post never`. The review stays a Markdown file in `.shark/local/reviews/`.

`pr-pointer.mjs check <file>` checks one file. Exit 0: valid. Exit 1: the problems are listed.

## Keys

| Key | Values | Meaning |
| --- | --- | --- |
| `host` | `github`, `gitlab`, `bitbucket`, `azure`, `other` | The host of the pull requests. `resolve` also gives the host of the `origin` remote, as a hint. |
| `via` | `manual`, `cli`, `mcp` | How shark reads and posts. |
| `post` | `never`, `ask`, `auto` | `never`: shark writes the file only. `ask`: shark shows the post and posts after the owner says yes, each time. `auto`: shark posts a comment review when the gate passes. |
| `approve` | `never` (default), `allow` | `never`: shark never sends an approval or a "changes requested" state to the host; the verdict is in the text of a comment review. `allow`: a post command can send the state. |
| `out` | a folder | Where the review files go while a review is open. Default `.shark/local/reviews`. A relative folder must be ignored by git; `resolve` reports it if not. |
| `pr:view` | a command | Prints the title, the body, the base and the head of `{pr}`. |
| `pr:diff` | a command | Prints the diff of `{pr}`. |
| `pr:checkout` | a command, optional | Makes the head of `{pr}` available in a worktree, so the tests and `test-bite.mjs` can run. |
| `pr:comments` | a command, optional | Prints the comments of `{pr}`: the replies of the author between rounds. |
| `pr:post` | a command | Posts the file `{file}` as one review comment on `{pr}`. |
| `pr:inline` | a command, optional | Posts one comment on one line. Without it, all findings go in the one review comment. |
| `mcp:view`, `mcp:diff`, `mcp:comments`, `mcp:post`, `mcp:inline` | an MCP tool name | The same jobs through a connector. The reviewer finds the tool with the tool search, and reads its arguments from its schema. |

Placeholders: `{pr}`, `{file}`, `{owner}`, `{repo}`, `{base}`, `{head}`, `{body}`. A command never merges, closes or
pushes; `check` refuses it, for the `pr:*` and the `mcp:*` keys. With `approve: never`, `check` also refuses a command
that approves or requests changes (`--approve`, `--request-changes`, `-a` or `-r` of a review command, a tool name
with `approve` or `request_changes`). To write a pipe in a command, write `\|`: it is read as `|`.

## Examples

Check each command with `--help` of your tool before you use it. The commands below are a start, not a contract.

### By hand (the default)

```markdown
# PR pointer: billing-api

| Key | Value |
| --- | --- |
| `via` | manual |
| `post` | never |
| `out` | `.shark/local/reviews` |
```

### GitHub, with the gh CLI

```markdown
# PR pointer: billing-api

| Key | Value |
| --- | --- |
| `host` | github |
| `via` | cli |
| `post` | ask |
| `pr:view` | `gh pr view {pr} --json number,title,body,baseRefName,headRefName,url` |
| `pr:diff` | `gh pr diff {pr}` |
| `pr:checkout` | `gh pr checkout {pr} --detach` |
| `pr:comments` | `gh pr view {pr} --comments` |
| `pr:post` | `gh pr review {pr} --comment --body-file {file}` |
```

### Through an MCP connector (for example Bitbucket, GitLab or GitHub)

```markdown
# PR pointer: billing-web

| Key | Value |
| --- | --- |
| `host` | bitbucket |
| `via` | mcp |
| `post` | ask |
| `mcp:view` | `<the connector tool that gets a pull request>` |
| `mcp:diff` | `<the connector tool that gets the diff>` |
| `mcp:comments` | `<the connector tool that lists the comments>` |
| `mcp:post` | `<the connector tool that adds a comment>` |
```

Write the real tool names of your connector. If the connector is not connected in the session, shark says so and
writes the file only.

## Set it up

When a review needs the pointer and none exists, the main session asks the user one time, with the host of the
`origin` remote as the suggestion: "How do you review pull requests on `<repository>`: by hand, with a CLI (which
one), or with a connector?" It writes `.shark/local/pr.md` from the answer and runs `pr-pointer.mjs check`. In a
workspace it asks whether the answer applies to all repositories (write the workspace file) or to this one (write
the repository file).
