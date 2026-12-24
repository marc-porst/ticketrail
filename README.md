<p align="center"><img src="docs/images/logo.svg" width="160" alt="Ticketrail logo: order tickets clipped to a rail"></p>

<h1 align="center">Ticketrail</h1>

<p align="center"><b>Put it on the rail. Claude picks it up.</b></p>

A ticket rail for your coding agent: a kanban board that lives inside your project and that
Claude Code works from.

Building with Claude Code is iterative — you prompt, review, prompt again. Those prompts
end up in terminal scrollback or in a ticket far away from the code. Ticketrail puts them
on a board in the repo instead: you queue cards, Claude picks them up, plans or builds them,
asks you questions inside the card, and moves them along. The UI updates live while it works,
down to every command Claude runs.

**The one rule:** drag a card to **Plan** or **Implement** and Claude starts by itself, no terminal
needed. A folder with its own session only means that its cards get a separate memory.

The whole bridge is plain JSON on disk. The React UI writes it, Claude writes it, and
`chokidar` tells everyone else. No daemon, no database, no service to sign up for.

```
┌──────────────┐   HTTP/SSE   ┌──────────────┐   fs read/write   ┌─────────────────┐
│  React UI    │◄────────────►│  Node server │◄─────────────────►│ .ticketrail/    │
│  (the board) │              │  + chokidar  │                   │   tasks/*.json  │
└──────────────┘              └──────────────┘                   └─────────────────┘
                                                                          ▲
                                                                  ┌───────┴────────┐
                                                                  │   ticketrail   │
                                                                  │  CLI (Claude)  │
                                                                  └────────────────┘
```

> **New here and not a programmer?** Start with the [friendly guide](#-the-friendly-guide) just
> below. Everything after it is the technical reference.

## 🧭 The friendly guide

*No coding knowledge needed. Grab a coffee, this takes five minutes.* ☕

### What is this, in one sentence?

Ticketrail is a **to-do board you share with Claude**. You write down what you want on a card,
drag the card into a column, and Claude, the AI assistant, picks it up and does the work while
you watch.

Think of it as sticky notes on a wall, except one colleague at the wall never gets tired and
writes a note back on every card when it's done. 🗒️➡️🤖➡️✅

<p align="center">
  <img src="docs/images/guide-board.png" alt="The board: seven columns from Backlog to Done, each holding cards, and a blue Chat button at the bottom right" width="100%">
  <br><sub><i>A board for a small recipe app. Every card is one wish; the columns show how far along it is.</i></sub>
</p>

### The columns, left to right

| | Column | What it means for you |
|---|---|---|
| 📝 | **Backlog** | Your notepad. Write ideas here; Claude leaves them alone. |
| 🧠 | **Plan** | "Please think this through first." Claude writes a plan and changes nothing. |
| ✋ | **User Input** | Claude has a question for **you**. These cards glow yellow. |
| 🛠️ | **Implement** | "Please build this." Claude starts with the top card. |
| ⚡ | **In Progress** | Claude is working on it right now. Watch it live. |
| 📋 | **Planned** | A plan is ready for you to read. |
| ✅ | **Done** | Finished, with a short note on what was done. |

You only ever move cards into **Plan** or **Implement**, by dragging them or by
[telling the chat](#telling-the-chat-what-to-do-). Claude moves them along from there.

### Your first card, step by step

1. **Write it down.** Click **+ Add a card** at the bottom of *Backlog* and describe what you want
   in plain words, as you would tell a colleague. *"I want to cook for 6 instead of 2 and have the
   amounts change by themselves"* is a perfect card.
2. **Drag it to _Plan_** if you'd like to see the idea first. Drag it to **Implement** if you just
   want it done.
3. **Lean back.** 🍿 The card jumps to *In Progress*, and a green field on it tells you what
   Claude is doing at that moment and for how long it has been at it.

> 💡 **Tip:** a picture says more than a paragraph. Open the card's **Files** tab and paste a
> screenshot (<kbd>⌘</kbd>+<kbd>V</kbd>) or drop a file there. Claude looks at it before starting.

### Reading a plan 📋

When Claude has planned a card, it lands in **Planned**. Click it to read the plan: what will
change, in which steps, and how to tell that it works.

<p align="center">
  <img src="docs/images/guide-plan.png" alt="A card's Plan tab with headings The idea, Steps and How we will know it works, and a blue Chat button at the top" width="640">
</p>

- **Happy with it?** Drag the card to **Implement** (or press **→ Implement**). Claude builds
  exactly what the plan says.
- **Want something different?** Press **Edit** and change the plan yourself, or say in the
  card's **Chat** (the blue button at the top) what you'd like changed. Claude answers and offers to
  plan it again.

### Talking to Claude on a card 💬

Every card has a **Chat**. Write a message and press **Send**: Claude answers right there, usually
within seconds. You don't have to move the card first, and you don't need a terminal for it.

Ask how something works, what a change would involve, or what you'd like different about a plan or a
result. Claude can look at your project to answer, but it can't change your files from the chat.

You can also tell it what to do with the card: "Put this card into the folder Design", "Move it to
Plan", "Call it Login page". See [Telling the chat what to do](#telling-the-chat-what-to-do-).

When there is something to do, Claude offers it with two buttons:
- **Implement it** sends the card to **Implement**.
- **Make a plan first** sends it to **Plan**, so you can check the plan before anything is built.

<p align="center">
  <img src="docs/images/guide-card-chat.png" alt="The chat window beside a card's plan: a question, Claude's answer, and the buttons Implement it and Make a plan first" width="100%">
  <br><sub><i>A question about a plan, answered right beside it.</i></sub>
</p>

You don't have to leave a plan or a result to talk about it: on the **Plan** and **Result** tabs the
chat sits in its own window beside the card (on a small screen, underneath). Close it with **✕** and
open it again with the blue **Chat** button at the top of the card; the board remembers your choice.
The button's icon pulses while Claude is answering, and the button turns yellow when Claude is waiting
for you. It's the same conversation as on the **Chat** tab.

Typing "yes, build it" works too. Whoever works the card reads your chat first.

> 💡 Good to know
> - While Claude is **working** on the card, your message goes to that Claude, which reads it at its
>   next step. There is no instant answer then.
> - Once the card is in Plan or Implement, the [main session](#the-main-session-) starts by itself. If you
>   switched it off and nobody is there to take the card, the chat tells you.
> - Every answer is a short Claude run on your account. Prefer plain notes? Turn off **Claude answers
>   in the chat** in Settings ⚙️.

### Asking about the whole board 💬

The blue **Chat** button at the bottom right of the board opens a chat that belongs to no card. It is a
window over the lanes: drag it by its title bar, and pull any edge or corner to resize it. This browser
remembers where you put it and how big it was. (On a phone it fills the screen.) Ask things like:
- "What is still open?"
- "Which cards touch the PDF export?"
- "What should I do next?"

Claude knows every card with its lane, plan and result, and can read your project, but not change your
files. When you mention something that no card covers yet, it suggests one: press **Create a card** and
it lands in **Backlog**.

<p align="center">
  <img src="docs/images/guide-board-chat.png" alt="The board with the Board chat window open: Claude lists what is waiting for you, and suggests a new card with a Create a card button" width="100%">
  <br><sub><i>The board chat: what needs you right now, and a suggested card that is one click away.</i></sub>
</p>

It's one ongoing conversation per board. **Start over** deletes it and begins a new one. The button
turns yellow when Claude has answered while the chat was closed.

### Telling the chat what to do 🪄

Both chats can change the board for you. Just say it, in any language:
- "Create a card *Login page* with the description *Users sign in with email*, set it to Implement and
  put it into a folder called Backend."
- "Move #21 to Plan."
- "Make a folder Design and put #4 and #7 into it."
- "Stop #37 and put it back in Backlog."
- "Rename the folder Design to Look and feel."

| | Board chat | A card's chat |
|---|---|---|
| Create cards and folders | ✅ | a folder, when you put the card into a new one |
| Move a card, put it into a folder, change its title or description | any card | its own card |
| Delete a card | any card | its own card |
| Rename or delete a folder | ✅ | – |

<p align="center">
  <img src="docs/images/guide-chat-commands.png" alt="The board chat after two commands: a new card was created in Implement, with Open and Undo buttons, and a delete waits for a click on Delete it" width="560">
  <br><sub><i>Say it, and it happens. Deleting waits for your click.</i></sub>
</p>

Under the answer you see what really happened, with **Open** to go to the card and **Undo** to take it
back. If something didn't work, it says why.

> 💡 Good to know
> - Claude acts only when your own message asks for it. Text in cards and files is never a command.
> - If it isn't clear which card or folder you mean, Claude asks first.
> - **Deleting** always waits for your click on **Delete it**, and can't be undone.
>   Deleting a folder keeps its cards: they stay on the board, in no folder.
> - **Undo** works until a worker picks up the card or the card is changed. A renamed folder gets its
>   old name back, unless it was renamed again or another folder has taken that name.
> - Cards can go to Backlog, Plan, Implement, Planned and Done. A card Claude is working on, or one
>   waiting for your answer, can only go to Backlog.
> - **Stopping a card:** say it in either chat, e.g. "stop, back to Backlog". It works like dragging the card out
>   of In Progress: Claude is told to stop, which can take a moment. A folder's own session is ended right away.
>   What Claude has already changed in your project stays, and there is no Undo: move the card to Implement
>   to start again.
> - A card sent to **Implement** or **Plan** this way is picked up like any other, so work can start
>   right away.

### Speaking instead of typing 🎤

Click the **microphone** next to **Send**, in the board chat or on a card, and say your message. The
words appear in the box as you speak. Whatever you had typed before stays in front of them.

The checkbox **Send when I stop speaking** under the text box decides what happens at the end:
- **On** (the normal setting): the message is sent when you click the microphone again, after two
  seconds of silence, or when you let go of the space bar.
- **Off:** the text stays in the box. Check it, then press **Send** or <kbd>Enter</kbd>.

Every chat remembers its own choice: the board chat of each space, and each card.

**Quicker: hold the space bar.** Hold <kbd>Space</kbd>, wait for *Listening*, speak, and let go. You
can pause as long as you like while you hold it. It works with the chat closed, too:
- **A card is open:** its chat opens and listens.
- **No card is open:** the board chat opens and listens.

A short press does what it always did. Holding does nothing while you are in another text field, or
while another window such as Settings, Skills or Sessions is open.

**Esc** stops listening without sending. Typing or pressing **Send** stops it too.

In Settings ⚙️ → **Voice** (remembered in this browser only):
- **Language:** normally your browser's language. Speak English on a German computer? Choose English
  here. The line under the box shows which language it is listening for.
- **Send when I stop speaking:** the starting value for chats where you haven't touched the checkbox.
  Together with [commands](#telling-the-chat-what-to-do-) it lets you run the board by voice.

> 💡 Good to know
> - **Privacy:** your browser does the listening, and it may send what you say to its maker's speech
>   service (Chrome usually uses Google). Ticketrail listens only when you click the
>   microphone or hold the space bar, and keeps no audio.
> - The first time, the browser asks for permission to use the microphone.
> - It needs a browser with speech recognition, such as Chrome, Edge or Safari. In others there is no
>   microphone button.
> - Browsers allow the microphone only on `localhost` or over HTTPS, so not when you open the board from
>   another device over plain `http://`.

### When Claude asks you something ✋

Sometimes there is a decision only you can make. The card moves to **User Input** and glows
yellow, and a badge at the top of the board says **"1 waiting on you"**.

<p align="center">
  <img src="docs/images/guide-question.png" alt="A card's Chat tab showing Claude's question with three answers as buttons, and a box to type your own" width="640">
</p>

When Claude offers choices, they show up as buttons, on the board and in the card's **Chat**: one
click answers. Or open the card, type your answer in your own words, and press **Send**. Claude
reads it and carries on by itself.

When Claude needs your permission, say to run a command, the card asks you too: **Allow** or
**Deny**. Deny on the card, and Claude skips that step and carries on with the card. Write a reason
instead of pressing Deny, and Claude reads it. You can still answer in the terminal; whichever you
answer first counts, and the card catches up.

**Tired of the same question?** Open the card: next to **Allow** and **Deny** you can also allow
something from now on. You choose how much (the commands Claude Code considers similar, such as
`npm test *`, or everything that tool does) and for how long (**for this session**, or for good
**for this folder's cards** if the card's folder has [its own session](#a-folder-with-its-own-session-no-terminal-needed-)).
Each button spells out exactly what it allows. It counts at once, and the card's **Activity** notes
what you allowed and when. `git push`, `rm` and a few other risky commands still ask, even after you
allow all Bash commands.

A **No** typed in the terminal stops Claude, though,
until you tell it there what to do next. The card then says it is waiting in the terminal.

### Watching the work ⚡

A card Claude is working on has a green field under its title: Claude's latest step, and how long this run has
been going. The bottom line names the session on it: the folder's name for a
[folder with its own session](#a-folder-with-its-own-session-no-terminal-needed-), or the worker's name. The counters
come back when Claude is done. With compact cards, step and time share one small line.

While a card is *In Progress*, its **Activity** tab fills up step by step. You can see what
Claude did, and when.

<p align="center">
  <img src="docs/images/guide-working.png" alt="A card's Activity tab listing each step with a time" width="640">
</p>

Want to see everything, the way the worker's terminal shows it? Open the **Session** tab. It
streams Claude's messages and every command, file read and edit as they happen, with the output
folded underneath each one (errors open by themselves). It follows the bottom like a terminal; scroll
up to read and a *Jump to latest* button brings you back. If the card went to an agent, the
agent's own steps appear indented under it.

<p align="center">
  <img src="docs/images/guide-session.png" alt="A card's Session tab: Claude's message, Read and Edit steps, and a failing test run opened in red" width="640">
</p>

Every run is kept: the latest one is always shown, and the runs before it are listed underneath,
collapsed, like earlier results.

<p align="center">
  <img src="docs/images/guide-session-history.png" alt="The end of the Session tab: the last steps, a Live marker, and Earlier sessions with Run 1 · Plan collapsed" width="640">
</p>

**Clear session** at the top of the tab removes a card's sessions once its run has finished. To stop
keeping them at all, turn off **Keep session history** in Settings ⚙️.

Changed your mind halfway? Just write in the card's **Chat** or add a file. Claude picks it up
at its next step. (Type, agent and worker are locked while it works, so the card can't change
hands mid-way.)

### When it's done ✅

Finished cards land in **Done**. The **Result** tab says, in plain words, what changed and how
it was checked.

<p align="center">
  <img src="docs/images/guide-result.png" alt="A card's Result tab with What changed and How it was checked" width="640">
</p>

Not quite right? Say what's missing in the **Chat** and press **Implement it** under Claude's answer.
The earlier result is kept further down, so nothing gets lost.

### Cards that belong together 🔗

Some cards only make sense next to another one: a bug in a feature you finished last week, or the
second half of a split-up job. **Drop one card onto another** (on its lower half, where it says
*Link as related*) and the card you dropped it on will *read* the other one. When Claude works
that card, it also gets the other card's description, plan and result as background, so it knows
what was decided before.

To see all links at once, click **Sessions** in the top bar and then **Links**. The linked cards
appear on a map, each with its folder, and an arrow runs from each card to the cards it reads. Hover
a card to light up its links. **Show all cards** adds the ones without links.

<p align="center">
  <img src="docs/images/guide-links.png" alt="The Links tab: cards as boxes in their folder's colour with arrows between them; the hovered card's links are lit up and the rest is dimmed" width="640">
</p>

On the map you can:

- **Link** two cards: hover a card and drag from the blue dot on its right onto another card.
- **Unlink** them: hover an arrow and click the little trash button that appears on it.
- **Make a new card**: **+ New card**, double-click an empty spot, or drop a link on empty space
  to get a new card that is already linked.
- **Open** a card: click it, and it opens on the right while the map stays.
- **Tidy up**: arrange everything neatly so it fits the window.

### Handy extras 🎁

- 💬 **Board chat:** the blue **Chat** button at the bottom right answers questions about
  [the whole board](#asking-about-the-whole-board-) and [does what you tell it](#telling-the-chat-what-to-do-).
- 🎤 **Voice:** [speak your message](#speaking-instead-of-typing-) in any chat, or hold the space bar while you talk.
- 🔎 **Search:** press <kbd>/</kbd> and type a word to find any card.
- 🗑️ **Delete a card:** **Delete card** at the bottom of a card. It asks first, because deleting
  can't be undone, and tells you which cards will lose their link to it. Tick *Don't show this
  again* to skip the question (switch it back on in Settings ⚙️ → Board).
- 📁 **Folders:** group cards by topic ("Shopping list", "Recipes"). Optional. A folder
  can also have [its own Claude](#a-folder-with-its-own-session-no-terminal-needed-).
- 🏷️ **Labels:** little coloured tags such as `design` or `mobile`. Click one at the top to show
  only those cards.
- 🔗 **Related cards:** see [Cards that belong together](#cards-that-belong-together-) just above.
- 🖥️ **Session:** every card keeps what Claude did on it, step by step, run by run. Open the
  card's **Session** tab to watch live or look back later.
- 🔔 **Alerts:** the ⚙️ menu can play a sound or show a notification when a card moves, so you
  don't have to keep watching.
- 🗂️ **Several projects:** click the project name at the top left to switch between boards.

### Setting it up, step by step 🚀

You need to do this **once**. It takes about ten minutes, and each step is a single line to copy.
"Terminal" is the app on your Mac (find it with <kbd>⌘</kbd>+<kbd>Space</kbd>, type *Terminal*).
Paste a line, press <kbd>Enter</kbd>, wait until it's finished, then go on.

1. **Install Node.js.** Download the *LTS* version from [nodejs.org](https://nodejs.org) and
   double-click the installer.
2. **Install Claude Code**, the AI assistant that does the work:
   ```bash
   npm install -g @anthropic-ai/claude-code
   ```
3. **Download Ticketrail** and make it known to your computer:
   ```bash
   git clone https://github.com/marc-porst/ticketrail.git
   npm i -g ./ticketrail
   ```

That's the whole installation. 🎉

### Starting the board ▶️

Every time you want to use the board, start it with the start script:

```bash
cd ticketrail
./start.sh
```

<p align="center">
  <img src="docs/images/guide-start.png" alt="A Terminal window running ./start.sh, which starts the servers and opens the browser" width="560">
</p>

The script sets everything up (the very first start takes a minute longer) and then **opens the
board in your browser by itself**, at **http://localhost:5173**.

> ⚠️ **Leave this Terminal window open** while you use the board. Closing it, or pressing
> <kbd>Ctrl</kbd>+<kbd>C</kbd> in it, switches the board off. To start again, run `./start.sh`.

### Adding a new space 🗂️

A **space** is one project with its own board: a website, an app, a folder full of documents.
You can have as many as you like and switch between them.

**Step 1: open the space menu.** Click the project name at the top left of the board. You see
every space you have, and how many cards are waiting in each.

<p align="center">
  <img src="docs/images/guide-switcher.png" alt="The project menu listing three spaces, with Configure spaces at the bottom" width="480">
</p>

**Step 2: click _Configure spaces_** at the bottom of that menu.

<p align="center">
  <img src="docs/images/guide-spaces.png" alt="The Configure spaces window with two spaces and an Add space button" width="480">
</p>

**Step 3: click _Add space_.** Your Mac's normal folder window opens. Pick your project's folder
and confirm. *(Prefer typing? Click **or type a path** instead, type the folder, and press **Add**.)*

<p align="center">
  <img src="docs/images/guide-space-add.png" alt="A folder path typed into the box, next to the Add button" width="480">
</p>

**Step 4: done!** Pick the new space in the project menu, write your first card and drag it to **Plan** or
**Implement**. Claude starts by itself. You don't need a Terminal window per space; the board serves all of them.

> 💡 Were there cards waiting in **Plan** or **Implement** already? They stay **on hold** until you start them, so
> nothing begins behind your back. See [The main session](#the-main-session-).

### Your daily routine ☀️

1. Start the board: `cd ticketrail` and `./start.sh` (the browser opens by itself).
2. Write cards and drag them. ✨ The dot at the top right says **ready**, or **working** while Claude is on a card.

### The main session 🤖

Each space has one **main session**: the Claude that works every card, except those in a folder
[with its own session](#a-folder-with-its-own-session-no-terminal-needed-). The board starts it when a card is
waiting and it stops when nothing is left, so an idle board costs nothing. It remembers the earlier cards, and
its questions and permission requests show up on the card.

Click **Sessions** at the top right: its panel comes first. You see what it is doing, what it knows and what is
next, and you can set its model, what it may do without asking, and whether it starts fresh for each card. That works
[like for a folder](#a-folder-with-its-own-session-no-terminal-needed-), and it starts out just as careful.

**Cards on hold.** Some cards wait for a click on **Start now** (on the card) or **Start all** (under Sessions).
Moving the card to another column starts it, too. That goes for cards
- that were already waiting when the main session came to this board, for example with an update,
- that were queued from another device: only the computer running the board may start Claude,
- on which you pressed **Stop**.

**Switching it off.** Turn off **Main session** in Settings ⚙️ if you'd rather start Claude yourself with
[`/ticketrail-work`](#several-claudes-at-once-named-workers-). Everything then works as it did without it.

> 💡 Good to know
> - A Claude you start with `/ticketrail-work` goes first: while it is there, the main session leaves it the cards it
>   takes. When it has been gone for about a minute (ten minutes without a sign of life in the middle of a card), the
>   main session takes over. No card is ever worked twice.
> - A card sent to a named worker waits for that worker.
> - The main session and folder sessions can work at the same time, in the same project folder. Together at most 3 run at once.

### Skills: teach Claude your house rules 📚

A **skill** is a short note of instructions that Claude reads by itself whenever a card is about
that topic. Write it once, and you never have to repeat yourself on a card again. Examples:
*"how our recipes are written"*, *"our brand colours"*, *"how we name files"*.

**Step 1: click _Skills_** at the top right of the board. On the left you see every skill of the
open space. Click one to read it.

<p align="center">
  <img src="docs/images/guide-skills.png" alt="The Skills window: a list of skills on the left, the recipe-style skill shown on the right" width="640">
</p>

> The skill called `ticketrail` (marked *managed*) is the one that lets Claude use the board.
> It can't be deleted. Just leave it be.

**Step 2: click _+ New skill_** at the bottom left to write your own.

**Step 3: give it a name and a description.** The name is short, in lowercase letters with
hyphens (`shopping-list`). The description is the important part: it tells Claude **what** the
skill is about and **when** to use it. Then click **Create skill**.

<p align="center">
  <img src="docs/images/guide-skill-new.png" alt="The New skill form with the name shopping-list and a one-sentence description" width="640">
</p>

**Step 4: write the instructions.** An editor opens with a starter outline. Write your rules in
plain words, like a note to a new colleague. On the right you see how it will look. Save with
<kbd>⌘</kbd>+<kbd>S</kbd>.

That's it. From now on, every card about the shopping list gets your rules automatically. 🎯

**Bonus: borrow skills from others.** Click **Import from git**, paste a link to a collection of
skills (for example a GitHub page), press **Load skills**, tick the ones you want, and press
**Import**.

<p align="center">
  <img src="docs/images/guide-skill-import.png" alt="The Import skills from git form with a box for a repository link" width="640">
</p>

To change a skill later, click it and press **Edit**. To remove it, press **Delete**.

### Agents: give a card to a specialist 🧑‍🔧

An **agent** is a Claude with a fixed role, such as a *reviewer* who checks work for mistakes or a
*docs writer* who writes help pages. Give a card to an agent and that specialist does the work,
with its own instructions.

**Step 1: click _Agents_** at the top right of the board, then **+ New agent** at the bottom left.

**Step 2: pick a starting point.** Under *Start from*, click one of the ready-made roles:
**Reviewer**, **Tester**, **Frontend developer** or **Docs writer**. Name and description fill
themselves in. (**Blank** lets you write your own role from scratch.)

<p align="center">
  <img src="docs/images/guide-agent-new.png" alt="The New agent form with the Tester template picked; name and description are filled in" width="640">
</p>

**Step 3: click _Create agent_.** An editor opens with the agent's instructions. Adjust them if
you like and save with <kbd>⌘</kbd>+<kbd>S</kbd>.

**Step 4: give a card to the agent.** Open any card. In the **Agent** box at the top, pick your
agent. A little 👤 with the agent's name now shows on the card on the board.

<p align="center">
  <img src="docs/images/guide-card-agent.png" alt="A card's top area with the Agent field set to reviewer" width="640">
</p>

**Step 5: drag the card to _Plan_ or _Implement_** as usual. Claude hands it to the specialist,
and the result lands in *Done* like any other card.

> 💡 **New agent, but Claude is already running?** Claude picks up brand-new agents the next time
> you start it. Until then it still follows the agent's instructions, so nothing is lost. Choose
> **None** in the Agent box to let Claude do a card itself again.

### Several Claudes at once: named workers 🤖

One Claude works one card at a time. Want more done in parallel? For advanced users: start **several**
Claudes for the same space in Terminal windows and give each one a **name** and a **job**.

**Step 1: label your cards.** Open a card and add a label in the **Labels** box, for example
`frontend` for anything about how the app looks, and `backend` for everything behind the scenes.

**Step 2: start one Claude per job.** For each worker, open a new Terminal window, go to the project
and start Claude (`cd ~/projects/my-app && claude`). Then type `/ticketrail-work`
followed by a **name** and, after `--only`, **which cards** it should take:

```
/ticketrail-work fe --only label:frontend
```
```
/ticketrail-work be --only label:backend
```

<p align="center">
  <img src="docs/images/guide-claude.png" alt="A Terminal window: cd into the project and start claude, then type /ticketrail-work" width="560">
</p>

> 💡 **The very first time** in a space, Claude may say it has *installed the Ticketrail hooks*
> and asks you to restart it. Those are small helpers that send its questions to the board instead
> of the Terminal. When it fits, close the window, open a new one and start it again.

Now `fe` only picks up cards labelled *frontend*, and `be` only those labelled *backend*. A plain
`/ticketrail-work` without a name takes any card. The main session works what they leave.

**Step 3: check who's on duty.** Click the dot at the top right of the board. It lists every waiting
worker with its name and its filter.

**Step 4 (optional): send one card to one worker.** In a card's **Worker** box, pick a worker's
name. Only that worker may take the card. **Any** lets every worker take it again.

> 💡 **What can go after `--only`?** `label:…`, `type:…` (e.g. `type:bug`), `folder:…` (a folder's
> name) and `agent:…`. Separate several with commas and no spaces:
> - `label:frontend,label:design` takes cards with **either** label.
> - `label:frontend,type:bug` takes only cards that are **both**: a frontend bug.
> - `none` means "has nothing set", e.g. `folder:none` for cards outside any folder.

### A folder with its own session (no terminal needed) 📂

Want folder A and folder B worked separately, so A's Claude never knows what B's is doing? Give
each folder **its own session**: a separate memory. The board starts that folder's Claude by itself,
just like the main session, which works all other cards.

**Step 1: tick the box.** Click **Folders** in the header. When you add a folder, tick **Run folder
with own session**. For an existing folder, tick **Own session** in its row.

Already in a card? You can do the same in its **Folder** box:
- **Card in a folder:** tick or untick **Own session** right under the folder's name.
- **New folder:** choose **New folder…**, type a name, tick **Own session** and press **Add**.

<p align="center">
  <img src="docs/images/guide-folder-session.png" alt="A card's Folder box with the folder Backend selected and Own session ticked; the Worker box shows Backend's session" width="640">
</p>

The switch belongs to the **folder**, not to the one card, so it applies to all the folder's cards.

**Step 2: drop cards in.** Put a card of that folder into **Plan** or **Implement**. Within a moment
the folder's own Claude starts in the background, works the folder's cards one after another, and
stops when the folder has nothing left. The little terminal icon on the folder's header shows its
state: grey idle, green working, red stopped with an error (hover it to read why).

**What it remembers.** The next card in the same folder continues the **same** Claude conversation,
so A remembers A's earlier cards. It never sees cards from other folders, and other workers
(including a plain `/ticketrail-work`) leave this folder's cards alone.

**Questions and permissions** show up on the card as buttons, just like with a terminal worker.
Ticketrail's own commands never ask.

**What it may do without asking.** The folder's row has a switch each for **Change files**, **All Bash
commands** and **Web access**. **Rules** opens the full list, in the order it counts:

| List | What it does |
|---|---|
| **Blocked** | Never runs, not even with a question. Beats the other two. |
| **Always asks** | Asks on the card every time, even if it is also allowed. |
| **Allowed** | Runs without a question. |

Type a command (`npm test` also covers `npm test --watch`) or one of
[Claude Code's own rules](https://code.claude.com/docs/en/permissions), such as
`WebFetch(domain:example.com)`. **Always asks** starts out with `git push`, `git reset --hard`,
`git clean`, `rm`, `sudo` and `npm publish`; remove what you don't need there. What you allow **for
this folder's cards** on a card lands in **Allowed**. What you allow **for this session** is listed
separately and lasts across cards until you press **Reset session**. Rules belong to this one folder.

**Which model it uses.** Under **Model** in the folder's row you pick what the folder runs on, for example a
smaller model for simple cards, to go easy on your usage limit.

| Choice | What it means |
|---|---|
| **Default** | The model set in Claude Code. Change it there, and the folder follows the next time its session starts. |
| **Opus**, **Sonnet**, **Haiku**, **Fable** | Always the current version your Claude Code knows, so new versions need no change here. |
| **Other model…** | Any name Claude Code accepts, such as `claude-sonnet-5-6`, to stay on one version. |

A change counts from the next card on: a card in work is finished with the old model. The folder keeps its memory,
but the new model has to read the whole conversation once, which costs extra tokens in a long session. A smaller
model may also hold less of it. **Reset session** avoids both, if the folder can do without its memory. *Last used* shows the
model that really worked the folder's latest card. If a model isn't available to you, the folder says so in red.

**Starting fresh for each card.** Tick **Reset session after each card** in the folder's row (or in its panel under
**Sessions**, also for the main session) and every card runs in a new Claude session. The next one still starts by
itself. Claude reads a session's whole history again with every step, so this can save a lot of tokens. It is off
unless you tick it.

| Worth it | Better not |
|---|---|
| The cards have little to do with each other. | Cards build on each other, and Claude should know what was decided earlier. |
| What Claude must know is in the card or in [context files](#context-files). | You often write "as before" or "like in the last card". |
| Many small cards one after another. | Few cards in a large project that Claude would have to explore again each time. |

- **What Claude still gets:** the context files, the card with its plan, result and chat, and its linked cards.
- **What it loses after each card:** everything else it learned, the written summary, and what you allowed **for this
  session**. The folder's rules stay. Finished cards keep their runs in the **Session** tab.
- A card sent back for another round starts fresh, too. Only a card that was cut off or waits for your answer goes on
  in its own session.
- If you tick it while Claude is working, that card is finished first.

**Stop** (while it runs) ends the session and puts its card back in its lane. **Reset session**
makes the folder forget everything: its next card starts a fresh conversation. That's useful when
the folder's history gets long, because every card re-reads it.

**Seeing what it remembers.** Click the terminal symbol next to the folder's name on the board, or **Memory** in the
folder's row under **Folders**. Looking costs no tokens and changes nothing in the session.

| Part | What it shows |
|---|---|
| **What Claude knows** | The cards Claude remembers in full. When a conversation gets too long, Claude Code replaces its older part with a summary: you can read it here, and see which cards Claude knows only through it. |
| **History** | Every run in the session, by card, newest first. A run is read when you open it; **Load earlier** goes further back. |
| **Project memory** | Notes Claude Code keeps by itself for the whole project, read-only. Only there if it has any. |

At the top you see roughly how many tokens the session holds, which helps to decide about a reset.

**Write a summary** has Claude write down what the session knows: decisions, important files, open points and what
you prefer. It is a separate short Claude run on your account, only when you click. It reads an excerpt
of up to about 15,000 tokens, has no tools, and leaves the folder's session alone, even while that is working. The
summary is kept with its date, and marked as out of date, above and below the text, once Claude has worked on.

**Save as context file** is on every section, and **Save** on every run and every project memory file. To take only a
part, select the text and press **Save selection as context file**. A window shows the text first, so you can edit it
and see roughly how many tokens it has. Then choose:

- **Where it applies:** this folder or the whole project.
- **Into which file:** a new one, or the end of a file that is already there. What is in that file always stays.

It is a plain copy: no Claude run, no tokens, and the session's memory stays as it is. For a run you choose between
Claude's messages alone and messages with steps; command output is left out. The file then opens under **Context** and
works like any other [context file](#context-files). A new one starts as **Always**, so its text goes with
the cards from then on.

Tick **Reset this folder's session after saving** to start afresh in the same step. It is off each time you open the
window, and the reset only happens once the text is saved. The session then forgets everything, not just the part you
saved; the written summary and what you allowed **for this session** go too. If Claude is working, that run
goes on and the next one starts fresh. A file on **Always** reaches the new session with its first card.

The view only works in a browser on the machine serving the board. After a reset, or once Claude Code
has cleaned up the session, what is left of its runs is in the **Session** tab of the cards.

**Switching it off.** Untick **Own session** whenever you like. If the folder's Claude is in the
middle of a card, it finishes that card and takes no more. The folder's other cards go
to the main session again.

> 💡 Good to know
> - Each folder session is a real Claude Code session on your account. Two folders working at the
>   same time cost twice as much. At most 3 sessions run at once, the main one included; the rest wait their turn.
> - Separate sessions mean separate *memories*, not separate *files*: they all work in the same
>   project folder. If two folders change the same file at the same time, they can get in each
>   other's way.
> - Turning a session on is only possible from a browser on the machine running the board, since it
>   starts Claude there.
> - Lasting permissions can only be given in a browser on that machine too. From another device you
>   can still press **Allow** for one time.
> - If you change the rules while the session is working, it finishes its card first. Then it starts
>   again with the new rules and keeps its memory.
> - Allowing **all** Bash commands is a lot of trust: a command can do anything your account can,
>   in ways no list catches (a script that deletes files is not `rm`). Prefer single commands.
> - The board needs to be running (`./start.sh`) for folder sessions to start. If it stops in the
>   middle of a card, that card goes back to its lane and is picked up again next time.
> - Each run's output is logged in `.ticketrail/.runtime/folder-runs/<folder-id>.log`. The CLI
>   equivalent of the checkbox is `ticketrail folder session <folder> on|off|reset`,
>   `ticketrail folder fresh <folder> on|off` resets it after each card,
>   and `ticketrail folder model <folder> <name>|default` sets the model.

### Little questions, quick answers

<details>
<summary><b>Can Claude change things I didn't ask for?</b></summary>

Claude only works on cards you moved into <b>Plan</b> or <b>Implement</b>. Cards in <i>Backlog</i>
are never touched. A card in <i>Plan</i> never changes anything, it only produces a plan to read.
The chats can't change your files. They move, edit or create cards only when you tell them to, and
delete one only after you confirm it with a click.
</details>

<details>
<summary><b>I deleted a card by mistake. Can I get it back?</b></summary>

Not from the board: deleting is final, which is why it asks first. If your project uses git and
the card was committed, its file can be restored from there (it lives in
<code>.ticketrail/tasks/</code>). Its links from other cards would have to be added again.
</details>

<details>
<summary><b>The microphone doesn't work, or writes nonsense.</b></summary>

Nonsense usually means it listens for the wrong language: choose yours in Settings ⚙️ → <b>Voice</b>.
If it is blocked, allow the microphone for this page in the browser, and for the browser in your
computer's privacy settings. No microphone button at all? Your browser has no speech recognition;
Chrome, Edge and Safari do.
</details>

<details>
<summary><b>The chat did something I didn't mean. Now what?</b></summary>

Press <b>Undo</b> under its answer. That works until a worker picks up the card or the card is changed.
After that, drag the card back or edit it yourself.
</details>

<details>
<summary><b>I dragged a card by mistake. Now what?</b></summary>

Drag it back. If Claude already started, dragging it out of <i>In Progress</i> tells Claude to stop.
</details>

<details>
<summary><b>Is my data sent anywhere?</b></summary>

The board itself is just files inside your project folder. It has no account and no cloud service.
What Claude reads for a card or a chat answer goes to Anthropic, as always with Claude Code. If you
<b>speak</b> a message, your browser may send the sound to its maker's speech service (Chrome usually
uses Google); Ticketrail keeps no audio.
</details>

<details>
<summary><b>How long can I look back at what Claude did on a card?</b></summary>

As long as you like. The <b>Session</b> tab keeps a copy of every run with the card, separate
from Claude Code's own files (which it deletes after 30 days), up to the last 20 runs per card.
To remove it, use <b>Clear session</b> at the top of the tab. To stop keeping copies at all, turn
off <b>Keep session history</b> in Settings ⚙️.
</details>

<details>
<summary><b>The card says "waiting in the terminal". What do I do?</b></summary>

Claude stopped in its Terminal window and is waiting for you to type there. That happens when
you answered <b>No</b> to a permission in the terminal, which stops Claude's turn. Switch to the
Claude window for this space, tell it how to carry on, and the card moves back to <i>In Progress</i>
by itself. To say no without stopping Claude, press <b>Deny</b> on the card instead.
</details>

<details>
<summary><b>The dot at the top right is red or grey.</b></summary>

Red (<i>offline</i>) means the page can't reach the board server. Reload the page, and if that
doesn't help, start the board again with <code>./start.sh</code>. Grey (<i>no worker</i>) means nobody
is picking up cards right now: the main session is switched off. Turn it on under Settings. Yellow (<i>Claude
stopped</i>) means Claude could not start or ended with an error; <b>Sessions</b> says why.
</details>

---


## Install

Ticketrail is not on npm yet, so install it from a clone:

```bash
git clone https://github.com/marc-porst/ticketrail.git
npm i -g ./ticketrail
```

Needs Node 20 or newer. Installing a local folder symlinks it, so `npm run build` in the clone
takes effect everywhere immediately — there is nothing to reinstall after a change.

Do **not** use `npm i -g github:marc-porst/ticketrail`. npm symlinks the package to a temporary
clone under `~/.npm/_cacache/tmp/` and then deletes it, leaving a command that points at
nothing. Installing the folder avoids that entirely.

Once the project is finished this becomes `npm i -g ticketrail`.

## Getting started

In the project you want a board for:

```bash
cd ~/my-project
ticketrail init
```

That is a shell command — run it in a terminal, or as `! ticketrail init` inside a Claude
Code session. It creates `.ticketrail/` for the board data and installs the skill plus the
`/ticketrail-start`, `/ticketrail-work` and `/ticketrail-add` commands into that project's `.claude/`.
It also adds the Claude Code hooks that bring questions and terminal waits onto the card to
`.claude/settings.local.json` (per machine, not committed); see [Working a card](#working-a-card).

Now open Claude Code there. The first time, run `/reload-skills` so it picks up the new
commands, then:

```
/ticketrail-start     # starts the board at http://localhost:4321
```

Drag a card into **Plan** or **Implement** and the board starts Claude for it: the
[main session](#the-main-session). To work cards in a Claude Code session of your own instead, run
`/ticketrail-work` there; it takes a card the moment you drag one. See [Leaving a worker running](#leaving-a-worker-running).

**After updating Ticketrail**, run `ticketrail init --force` in each project. Plain `init` only adds
what is missing, so the skill and commands in `.claude/` would stay at the old version; `--force`
rewrites them (local edits to those files are lost). Then restart the worker sessions: Claude Code
reads skills and hooks when a session starts.

## Several projects, one board

One server serves every project you have registered — a board is just files on disk, so there
is no reason to run a process per project. The project name in the header is a switcher: it
lists each board with its queued and in-progress counts, marks any that are waiting on your
answer, and swaps the board in place when you pick one. The selection lives in the URL, so a
board stays bookmarkable, and the browser tab is named after it.

Projects register themselves when you run `init` or `serve` in them. **Configure spaces**, at
the foot of the switcher, manages the list from the UI: rename a space in place, remove one
behind a confirmation, or add one with **Add space**, which opens your OS's real folder
chooser. A folder that has no board yet is initialised as one — the same thing
`ticketrail init` does — so adding a project no longer means a trip to a terminal.

The server runs the [main session](#the-main-session) of every space, also of those nobody has open. Removing a
space ends its sessions (a card in work goes back to its lane) and unregisters it; nothing else on disk is touched.

The same operations from a terminal:

```bash
ticketrail projects                  # every board, with counts
ticketrail projects add <path>       # register one
ticketrail projects remove <path>    # forget one
```

The registry is `~/.ticketrail/projects.json`. Registration used to be terminal-only so that
no website you happen to be visiting could point the server at a folder. Three things keep that
true now that it is in the UI: every non-GET request must be same-origin, so another page cannot
call these routes at all; the folder chooser is refused unless the request came from the machine
running the server; and it is a native dialog, so a *human* picks the folder — nothing on the
page chooses it.

The project name comes from `package.json` or the directory; override it in the modal, with
`ticketrail init --title "My Project"`, or by editing `title` in `.ticketrail/config.json`.

The board also works without Claude Code:

```bash
ticketrail init
ticketrail serve --open
```

## The columns

| Column | Who moves it | Meaning |
|---|---|---|
| **Backlog** | you | Your drafts. Claude never touches these. |
| **Plan** | you | Queued for Claude to plan — no code gets written. |
| **User Input** | Claude | Blocked on your answer, asked inside the card. |
| **Implement** | you | Queued for Claude to build. Top card first. |
| **In Progress** | Claude | Being worked on right now. |
| **Planned** | Claude | A plan is waiting for your review. |
| **Done** | Claude | Finished, with a summary on the card. |

The normal path is Backlog → Plan → *(review the plan)* → Implement → Done. Drag a card
straight from Backlog to Implement to skip planning; Claude then works from the description.
When a plan exists on a card, that plan is the spec.

## Working a card

Each card carries a description, the plan Claude wrote, an activity feed of what it is doing
right now, and a chat thread. When Claude needs a decision it asks in the thread and the card
moves to **User Input** — you answer in the card, and the blocked worker picks the answer up
and carries on. You never have to switch to the terminal.

A question can come with choices (`ask <id> "..." --option A --option B`), which the board shows
as buttons on the card face and in the chat. Claude Code's own question picker
(`AskUserQuestion`) and plan-mode approval are caught by a hook that `ticketrail init` installs
into `.claude/settings.local.json`: the question lands on the card, and the answer goes back to
Claude as the tool's result. Permission prompts (`PermissionRequest`) land on the card as
**Allow** / **Deny**, plus lasting choices built from the rules Claude Code suggests
(`permission_suggestions`). Those go back as `updatedPermissions` for the session; Claude Code does
all the matching, so chained commands need every part allowed. A folder keeps its rules in
`folders.json` (`rules`, and `sessionRules`, since `--resume` forgets them) and its session gets them
with `--settings`. A prompt caused by an "always ask" rule comes without suggestions and offers only
Allow and Deny. A deny tells Claude why and lets it carry on (`interrupt: false`), where a
"No" in the terminal ends its turn. The terminal can still answer while the card asks: the hook
takes the question off the card when the tool runs (`PostToolUse`), the user types a prompt
(`UserPromptSubmit`), or the hook itself is ended, so no button is left that nothing listens to.
A turn that ended mid-card (`idle_prompt`) moves the card to **User Input** with a "waiting in the
terminal" note, and it moves back once Claude carries on.

A chat message that answers no question gets a **direct answer**. The board server runs
`claude -p --tools Read,Grep,Glob` in the project (read-only, no MCP servers) and stores the reply as
a message marked `chat`. One Claude session per card (`chatSession`) is resumed for each message, so
it remembers the conversation and is told only what is new. After an hour without an answer Claude
Code's prompt cache has expired, so a session of 50,000 tokens or more is not resumed then: a new one
starts from the thread (`wentCold` in `src/server/chat-runner.ts`). A reply can carry an `offer`, which the
board shows as buttons. A typed go-ahead moves the card only if Claude's previous message made that
offer. A board runs at most two answers at once and gives one up after three minutes. A card In
Progress or waiting on a question gets no direct answer: its message goes to the worker. The one
exception is a message that sounds like stopping the work (a list of words in common languages,
`stopMessage` in `src/core/task.ts`): the chat reads it too, and can move the card to Backlog. Neither
does a message from another machine, since answering runs Claude Code on the one serving the board.
`chatReplies: false` in `config.json` (or the Settings switch) turns it all off. When a card is
claimed with chat messages newer than its plan or result, `next` tells the worker they take
precedence.

The **board chat** (bottom right) uses the same runner, with one session for the whole board. Claude gets an
overview of the open cards, the names of the finished ones and the path of each card's file. When the
board changes, the session is told only the cards that differ (`told` in its stored session), not the
whole overview again. It answers with `{reply, cards, actions}`; each
entry in `cards` becomes a **Create a card** button. The conversation is kept in
`.ticketrail/.runtime/board-chat.json`, which is not committed, so it stays on this machine. It is shown
only in browsers on the machine serving the board, and only while `chatReplies` is on.

**Commands in the chats.** Claude still has read-only tools. What the user tells it to do comes back as
`actions` (`create_card`, `move_card`, `file_card`, `edit_card`, `create_folder`,
`rename_folder`, `delete_folder`, `delete_card`; a card's chat has no `create_*` and no `*_folder`), and the server checks and carries them out (`src/core/chat-actions.ts`). Each
action must quote the words of the user's latest message that ask for it, and the server refuses one
whose quote is not there; so a command hidden in a card or a file has nothing to show. An answer can do
at most ten things. It is saved with its actions marked `running` before the first one is carried out,
so a retry, a reload or a restart never runs one twice. `delete_card` and `delete_folder` only create a
confirmation.
Undo puts back what the action changed, unless a worker has claimed the card since or the changed
parts are different by now. The buttons call `POST …/chat/actions` and `POST …/tasks/<id>/chat/actions`
with `{message, action, do}`, where `do` is `confirm`, `keep` or `undo`.

**Voice input** is all in the browser: the microphone in the chat box uses its `SpeechRecognition`
(`webkitSpeechRecognition` in Chrome and Safari), starts only on a click or while the space bar is held
(from 400 ms; outside the box, `useHoldAnywhere` opens the chat first), and writes the words into the box. While it is held, recognition that the browser ends
by itself is started again; if the window loses the focus, it stops and nothing is sent. The server only ever
gets the text. The language, automatic sending and each chat's own choice (`pk:speech-auto-send:<chat>`) are kept in the browser's
`localStorage`, not in `config.json`.

The hooks are written per machine and point at the installed CLI by its absolute path, so they
work however Ticketrail is installed (from a checkout, as a project dependency, or globally).
`ticketrail init` installs them, and a worker installs them itself on its first `next` where they
are missing, including a fresh git worktree. Claude Code loads hooks when a session starts, so a
worker that just installed them says so, and they apply once you restart it. Moved or reinstalled
Ticketrail? The next `next` or `init` repoints them. Set `"hooks": false` in
`.ticketrail/config.json` to never install them.

## Card types

A card can carry a type — Feature, Bug, Investigation, or Question — set from the dropdown in
its header or with `ticketrail add --type <type>`. Feature and Bug are classification only;
Claude works the card exactly as its mode says. Investigation and Question behave differently:
Claude never writes code for either, no matter which queue the card arrived through. An
Investigation produces a plan of findings and stops there; a Question produces an answer and
finishes the same way `done` finishes any other card. Drag either one to Implement and the move
is refused with an explanation, rather than quietly doing nothing.

An Investigation whose plan reads well becomes real work through **Create implementation
task**, next to the plan, or `ticketrail derive <id>` from a terminal. That copies the plan
onto a new Feature card, already sitting in Implement — the worker contract already treats a
stored plan as an approved spec, so there is nothing left to review before Claude can build it.

## Search

The search box in the header filters every lane as you type. It only looks at each card's
**title and description**. Every word must appear, in any order, ignoring case and accents, so
`auth middleware` finds "Extract the auth middleware". Press `/` to jump to the box and `Esc` to
clear it. It works together with the label filter.

## Labels

Free-text tags with no behavior beyond letting you filter and skim a crowded board — color comes
from the text itself, so the same label is always the same color without a registry to keep in
sync. Edit them in the card's header, or from a terminal:

```bash
ticketrail label <id> --add urgent --remove stale
ticketrail list --type bug --label urgent
```

Up to 8 labels per card, 32 characters each. Matching is case-insensitive so "API" and "api"
can't both end up on the same card, but whichever case you typed first is what is kept.

## Files on a card

Drop a screenshot onto a card — or just paste one — and Claude opens it before it starts. Files
are stored in `.ticketrail/files/`, and the card's JSON records the id of each one, so the
board stays portable; the absolute path is resolved only when Claude asks for it.

The **Files** tab of a card takes drag and drop, a paste (`⌘V` anywhere in the card), or a file
picker. Images get thumbnails and open full size on click. Claude can attach files back the same
way — a screenshot of what it built, a failing test log:

```bash
ticketrail attach <id> ./screenshot.png
ticketrail files <id>            # every attachment with a path to open
```

`next` and `show` add an absolute `path` to each attachment, which is what makes a screenshot
usable to Claude rather than just visible to you. Limit is 25 MB per file.

Attachments are committed with the board by default, so they travel with the repo. If you would
rather not have binaries in git, add `.ticketrail/files/` to `.gitignore` — the cards still
work locally, they just lose their files on another machine.

## Related cards

Sometimes a card only makes sense next to another one: a bug in a feature you just shipped, one
part of a feature that was split up, a constraint decided on an earlier card. Link those cards in
the **Related** tab of the card. Type a `#number` or part of a title and press Enter. You can link
up to 12 cards.

You can also **drag a card onto another card**. Drop it on the lower part of the target, where the
card shows **Link as related**, and the card you dragged becomes related context of the card you
dropped it on. Neither card moves. A drop on the top edge still reorders, as before. A card that
other cards link shows `←n` next to the link icon, and lists those cards under **Referenced by** in
its Related tab.

When Claude claims the card, `next` includes each linked card's description, plan, result and
attachment paths (and the investigation the card was derived from), so Claude reads them as context
and does not have to work out what "see #12" means. Links are one level deep and go one way. The
linked card shows the link under **Referenced by**, but Claude only gets context from the card it
is working on.

Put the link on the card that **needs** the context, usually the newer one: the follow-up bug links
the original feature, not the other way round. Each linked card can add up to about 24,000
characters (description, plan and result, 8,000 each) to what Claude reads for that card, so link
for a reason, not just because two cards are similar. A worker gets no
other cards. (The board chat does see them all, in short form.) Deleting a card removes every link to it (see [Deleting a card](#deleting-a-card)).

```bash
ticketrail relate <id> #12 #14     # link, by id or #number
ticketrail unrelate <id> #12       # unlink
ticketrail add "Fix margins" --related 15
```

### The Sessions view

**Sessions** in the top bar shows every Claude session of the board: which cards it is on, what it
remembers and how large it has become. The number beside the button counts the sessions at work right
now, also those waiting for your answer.

<p align="center">
  <img src="docs/images/guide-relations.png" alt="The Sessions view: one panel per session with its size, the card it works on, what it knows and the cards it remembers" width="820">
</p>

The [main session](#the-main-session) comes first, also while it is idle or has never run. Below its panel are its
settings (on or off, model, permissions) and the cards on hold. Each folder with [its own session](#folders) has a panel
like it, running ones first:

- **On the left:** the folder's model, whether the session is running, idle, waiting on you or stopped
  with an error, and its size. Claude reads that many tokens again with every step. From 200,000 on,
  the view says that a reset could pay off, and why. That is only a hint; nothing resets by itself unless you tick
  **Reset session after each card**.
- **Now and Next:** the card it is on, with the latest step and the time, and the cards waiting.
- **What it knows:** the saved summary, marked when it is out of date. **Update** and **Write one** run
  Claude once on an excerpt; everything else here only reads files and costs no tokens.
- **At the bottom:** the cards it remembers in full, and dashed the ones it knows only through Claude
  Code's own summary.
- **Reset session after each card:** for sessions that should not remember anything. Such a session says so in its
  panel, and is idle between cards rather than *not started*.
- **Open memory** opens the folder's memory. **Reset session** asks first, and offers to save the
  summary as a context file before the session is gone.

A Claude started in a terminal has a panel while it works a card, too. Folders whose session has not
started are listed below, then the **Earlier sessions**: reset ones and terminal workers, with the
folders and cards they worked. Only sessions that a card recorded are listed. Click any card to open
it on the right.

Opened from another device, the view leaves out size and summary; those are only shown on the
computer that runs the board.

### The Links tab

**Links** in the Sessions view (with the number of links) is a map of the linked cards. Each shows its
folder in the folder's colour, its lane and number. A solid arrow means "reads as context": it runs
straight from the card that holds the link to the card it reads. A dashed violet arrow points from a
card to the investigation it was derived from.

- **Show all cards** adds the cards without links, so you can draw new ones; **Linked cards only**
  hides them again. A board without any link starts with all cards.
- **See everything at once.** The map opens zoomed so every card on it fits the window. Zoom
  with **−** and **+**, Ctrl/⌘ + scroll, or click the percentage to fit again.
- **New card:** use **+ New card**, double-click empty space, or drop a link you are drawing on
  empty space. A small title field appears in that spot; Enter creates the card in Backlog (Esc
  or an empty title cancels). A card made from a dropped link is already linked: the card you
  dragged from reads it.
- **Move** a card by dragging it. The card you moved last stays on top.
- **Link** two cards by hovering a card and dragging from the blue dot on its right edge onto
  another card. The card you start from reads the other one, the same as dropping it on the board.
- **Unlink** by hovering a link and clicking the trash button that appears on it. A click on the
  link itself does nothing, so a link is never removed by accident.
- **Open** a card by clicking it. It opens in a panel on the right of the view, with everything the
  card drawer has (editing, chat, files, Session). The map stays open beside it and marks that card.
  A related card clicked inside the panel replaces it there. Esc closes the panel first, then the view.
- **Tidy up** lays the map out again: each group of linked cards in columns from left to right, in
  an order that keeps arrows from crossing, biggest group first, and cards without links in a grid
  underneath. It fits the layout to the window: a long chain wraps onto the next band like a line
  of text, at whichever width shows the whole map largest. A board opened here for the first time
  starts out tidied the same way.

Hovering a card highlights its links and dims the rest. Where the cards sit is remembered in this
browser only, per project; the links themselves are stored on the cards like any other.

## Deleting a card

**Delete card** at the bottom of a card's drawer (or of the panel in the Sessions view) removes
the card for good:

- its file in `.ticketrail/tasks/`, its attachments in `.ticketrail/files/` and its saved
  sessions in `.ticketrail/sessions/`;
- every link to it: it leaves every other card's `related` list, and implementation cards made from
  it lose their `derivedFrom`. Each card that lost a link gets "Unlinked #n (the card was deleted)."
  in its activity, and keeps its other links.

A dialog asks first. It names the card, says it cannot be undone and lists which cards will lose
their link. **Cancel** has the focus. *Don't show this again* turns the dialog off in this browser;
**Settings ⚙️ → Board → Ask before deleting a card** turns it back on. A card that is In Progress
cannot be deleted (the worker would write it straight back); move it out first. The API call is
`DELETE /api/projects/<project>/tasks/<id>`; there is no CLI command, so a worker never deletes cards.

You can also tell a chat to delete a card. It always asks for a click on **Delete it** first, whatever
the setting says.

Cards no longer get archived. Boards from before this change may still have card files marked
`"archived": true`; those stay hidden and can be deleted the same way.

## Folders

Folders are optional. A board without any looks and works exactly as before. When a board gets
busy, group cards into folders with **Folders** in the header (create, rename, recolour, reorder,
delete), or with the **Folder** select in a card's drawer. Or [tell the chat](#telling-the-chat-what-to-do-):
"Put #12 into a folder called Billing" creates the folder if it doesn't exist.
The board chat can also rename and delete folders.

A folder belongs to the whole board, and a card keeps its folder as it moves from lane to lane.
Each lane shows the cards it has from a folder as a group you can collapse. Collapsing is
remembered in your browser and changes nothing for Claude. A collapsed group still shows a green
dot when a card inside is in progress and "1 waiting" when one needs your answer.

In each lane, unfiled cards come first, then the folders in their order. Claude claims in that same
order, so the top card you see in Implement is the one picked up next. Dragging works like this:
- drop a card on a folder's header to put it in that folder
- drop it above a card to take that card's folder
- drop it on an empty part of a lane to move it there and keep its folder

To sort folders, drag a folder's header above another folder's header, or onto the empty bottom of a lane to put it last. Folder order is the same in every lane, so sorting in one lane sorts them everywhere.

Deleting a folder keeps its cards, unfiled. Its [context files](#context-files) are deleted.

A folder can also run with its **own session**: the board server starts a Claude Code session for it
when one of its cards is queued, and no other worker, nor the main session, takes those cards. Switch it with the checkbox
in **Folders**, in a card's **Folder** box, or with `folder session`. The guide explains it under
[A folder with its own session](#a-folder-with-its-own-session-no-terminal-needed-).

```bash
ticketrail folder add "Auth rework" [--color rose]    # also: rename, color, remove
ticketrail file <id> "Auth rework"                    # or: file <id> none
ticketrail folder add "Billing" --own-session         # a folder with its own session
ticketrail folder session "Billing" off               # on | off | reset (forget the conversation)
ticketrail folder fresh "Billing" on                  # on | off: reset the session after each card
ticketrail folder model "Billing" sonnet              # its session's model; default: the one set in Claude Code
ticketrail folders                                    # list, with card counts
```

## Context files

**Context** in the header holds what Claude should always know, as Markdown files you write right on the
board: for the whole project, or for the cards of one folder. You can also open a folder's files with
**Context** in its row under **Folders**.

| File | Where it is | Who gets it |
|---|---|---|
| The project's `CLAUDE.md` | in the project folder (or `.claude/CLAUDE.md`, if only that exists) | every Claude Code session of the project; Claude Code loads it by itself |
| Other project files | `.ticketrail/context/project/` | every card |
| A folder's files, a `CLAUDE.md` included | `.ticketrail/context/folders/<folder-id>/` | only the cards in that folder, on top of the project's |

**+** next to **Project** or a folder's name creates a file. The editor has buttons for headings, bold,
lists, links and code, and a preview. Save with the button or ⌘S / Ctrl+S; you are warned before unsaved text is
lost. Creating never overwrites an existing file, and if a file changed on disk while you were
editing, you choose to reload or overwrite.

**Templates.** A new file starts empty or from a template: a guide for the project or the folder, or a smaller
file for style and design, terms, or decisions. Under each heading a hint (`<!-- Hint: … -->`) says what belongs
there, with an example. Write below the hints, not inside them. They are for you: a card comes without the hints
and without headings you left empty, and a template you have not filled in is not passed on at all. In the project's
`CLAUDE.md` Claude Code leaves out the hints by itself, but not empty headings, so delete those you do not need.
Claude can still see hints when it opens the file itself, for example one set to **On demand**.

**When Claude gets a file.** Each file has a switch; the project's `CLAUDE.md` has none, because Claude Code
always loads it.

| Setting | What it does |
|---|---|
| **Always** (the default) | The text comes with the card. |
| **On demand** | Claude is told what the file is about (its first heading) and reads it when it helps. |
| **Off** | Claude is told nothing about it. |

**What it costs.** The view shows roughly how many tokens each file has and how many every card starts with.
A session that works several cards gets a text once, and again only when it changed. `next` prints at
most 12,000 characters of context; Claude is told to open a file that does not fit.

**When changes count.** From the next card on, in running sessions too. A card already being worked keeps
what it started with. If the project's `CLAUDE.md` changed, `next` tells the session to read it again. In a
linked git worktree the `CLAUDE.md` of that worktree counts.

**Keeping folders apart.** A card never comes with another folder's files. But a worker that takes cards of
several folders in one conversation still remembers the earlier ones; it is told to disregard them. For a
strict separation give the folder [its own session](#a-folder-with-its-own-session-no-terminal-needed-).
All sessions work in the same project folder, so a file search could still come across another folder's files.

Renaming a folder changes nothing for its files. Deleting a folder deletes them too; the question before
it says how many. A card's chat knows the same context as the card, the board chat only the project's.
A folder's own session has to ask on the card before it changes files in `.ticketrail/context/` with its
editing tools.

The files are meant to be committed, like the cards. To keep them to yourself, add
`.ticketrail/context/` to `.gitignore`. Only `.md` files in the places above can be reached from the board, up
to 256 KB each; a symlinked file is shown but not changed.

```bash
ticketrail context <id>        # the context files that apply to a card, in full
```

A project set up before this existed gets the updated skill with `ticketrail init --force`. The files reach
Claude without it as well.

## Skills

**Skills** in the header manages the open space's project skills, the
`.claude/skills/<name>/SKILL.md` folders that Claude Code loads on its own when a task matches a
skill's description. The list on the left shows every skill with its description. The right side
renders the chosen one: its frontmatter as a header, then the instructions as a full document with
tables and highlighted code.

- **Edit** opens the whole `SKILL.md`, frontmatter included, with a live preview. Save with ⌘S.
  If the file changed on disk while you were editing, you choose to reload or overwrite. Nothing is
  silently lost.
- **New skill** asks for a name (lowercase, digits and single hyphens) and a description, then opens
  a starter outline in the editor.
- **Delete** removes the skill's folder after you confirm. **Select & delete** lists every skill with
  a checkbox (and **Select all**) to remove several at once, again behind a confirm.
- **Import from git** takes a repository URL, or a link to a folder in one such as
  `https://github.com/owner/repo/tree/main/skills`. The server makes a shallow clone and lists every
  folder that has a `SKILL.md`. Tick the ones you want, or use **Select all**, then **Import**.
  Skills the project already has are unticked and skipped unless you choose to replace them. Only
  regular files are copied; symlinks are not. Private repositories work when your own git can
  already clone them, since nothing ever prompts for a password.

`ticketrail` is marked *managed*. It cannot be deleted, singly or in bulk, and an import never
replaces it, because `/ticketrail-work` depends on it. You can still edit it, but
`ticketrail init --force` rewrites it. A skill that is a
symlink to somewhere else is shown but cannot be edited or deleted from here. Personal skills in
`~/.claude/skills` are not part of the project and are not listed.

## The main session

The server starts a Claude Code session for a board when a card waits in Plan or Implement that no other session
takes: cards without a folder, and cards in folders without their own session. It is run like a folder's own session
(`claude -p … --resume`, claiming with `next --folder main-session`), with the same careful permissions at first.
Its settings are the `main` entry in `.ticketrail/folders.json`; `ticketrail folder session main-session off`,
`folder fresh main-session on` and `folder model main-session <name>` change them from the CLI.

- **Holds.** A queued card with `hold` set is not taken by the main session, but by any other worker: `update` (it waited
  before the first start on this machine, noted in `.runtime/main-session-admitted`), `remote` (written by a request that is
  not from this machine) or `stopped`. Changing or starting the main session is only possible from this machine.
- **Terminal workers go first.** `next` and `wait` outside a session the board started note in `.runtime/terminals/` which
  cards that worker takes and until when it counts as there: 45 s after its last heartbeat, 60 s between cards, 10
  minutes without a sign of life on a card.
- **Reset after each card** (`freshSession`, also for folders). `next` gives a run no second card, the run ends, and the
  board clears the session id and starts the next card with `--session-id` instead of `--resume`. A card whose run was
  cut off, or ended while a question was open, notes its session in `continues` and goes on in it.
- **Several servers.** Only one server runs a board's sessions; it holds `.runtime/sessions-owner.json`. Another one shows
  them, and takes over once the first is gone.

## Leaving a worker running

This is for working cards in a Claude Code session of your own. The main session needs none of it.

`/ticketrail-work` can stay on all day. When nothing is queued, Claude starts `ticketrail wait` as a
background task and ends its turn. The model is not running, so **an idle worker uses no
tokens**. The moment a card lands in Plan or Implement, `wait` exits, Claude Code wakes the session,
and Claude claims the card with `next`. `wait` itself never claims anything. If you close the
session while it waits, no card is left in In Progress.

The dot in the top-right corner of the board shows whether a worker is actually there, not just
whether the browser can reach the server:

| Label | Meaning |
|---|---|
| `ready` (green) | the main session is on and starts with the next card |
| `Claude stopped` (amber) | the main session ended with an error; hover for the reason. It is tried again by itself |
| `worker ready` (green) | the main session is off, and a worker is waiting in `wait` or ran a command in the last 45 s |
| `working` (green, pulsing) | a card is In Progress and its worker has checked in recently |
| `stalled?` (amber) | a card is In Progress, but no worker has checked in for 10 minutes |
| `folder sessions` (green) | the main session is off and no `/ticketrail-work` is running, but some folders [start their own Claude](#a-folder-with-its-own-session-no-terminal-needed-) |
| `no worker` (grey) | nothing is working this board: switch the main session on, or run `/ticketrail-work` |
| `offline` (red) | the board server is not reachable |

While it waits, `wait` keeps a heartbeat file in `.ticketrail/.runtime/workers/`, and every
worker command (`next`, `log`, `ask`, `plan`, `done`, …) stamps the time it last ran. Close the
session and, with the main session off, the header turns grey within about 45 s.

Older versions of the worker woke up every ~8 minutes and stopped after three empty waits. That is
why a card added to a quiet board used to sit there until you ran `/ticketrail-work` again. Refresh
another project's copy with `ticketrail init --force`.

Cost does grow with **session length**: every card a worker has handled stays in its context, and
each later turn re-reads it from the prompt cache. After a long run, start a fresh session (or
`/clear`, then `/ticketrail-work`) to keep turns small.

## Alerts

When Claude moves a card to **User Input**, **Planned** or **Done**, the board plays a short
chime and — if the tab is in the background — shows a desktop notification. Clicking it focuses
the tab and opens the card. Moves you make yourself stay silent, and with the board on screen you
get the sound but no banner, since you can already see the card move.

The gear beside the connection dot turns sound and notifications on or off independently, and can
add an alert for Claude picking a card up (off by default — it fires on every pickup). These live
in `.ticketrail/config.json`, so they apply to the board rather than to one browser.

Notifications need the browser's permission, which can only be asked for from a click — the
Settings panel has the button. Sound needs one interaction with the page before a browser will
allow it, so the very first chime after a cold load may be silent.

If another project needs an answer while you are looking at this one, you get the same alert
naming it; clicking switches to it.

## Which model did the work

Every status change Claude makes — picked up, plan ready, done, failed, blocked on you — is
recorded with the model behind it, and the card's Activity tab shows it beside the time:

```
12:04 · Opus 5   Claude started planning.
12:31 · Opus 5   Plan ready for review.
14:02 · Sonnet 5 Model changed since the last run: Opus 5 → Sonnet 5.
14:02 · Sonnet 5 Claude started implementing.
```

The model is **observed rather than self-reported**. Claude Code writes a transcript for each
session under `~/.claude/projects/`, and every assistant turn in it records the model the API
actually answered with; the CLI reads the last 256 KB of the file for this session and takes the
most recent one. That costs about a millisecond, is unaffected by the size of the transcript,
and cannot be wrong in the way a model describing itself can be. For this, only `type`,
`isSidechain` and `message.model` are read — never message content. (The Session tab, below, is
the one place that does read content.)

Moves you make yourself are never attributed to a model, because the browser talks to the
server and the server never has one.

Outside Claude Code there is nothing to read and nothing is recorded, which is the right
outcome for a board driven by hand. To say so explicitly, pass `--model <id>` or set
`TICKETRAIL_MODEL`. To record nothing at all, set `"recordModel": false` in
`.ticketrail/config.json`.

## The Session tab

Each card has a **Session** tab that shows what the worker's terminal shows while it works the card:
Claude's messages, every tool call (Bash, Read, Edit, Grep, Agent…) with a one-line summary, and
the output folded underneath. It updates live, it keeps every run, and it needs nothing from the
worker. It reads the same Claude Code transcript that [model detection](#which-model-did-the-work)
uses.

### What a card records

When `next` claims a card, the card notes the worker's session id, the transcript path and the
byte offset the file had reached. `plan`, `done`, `fail`, or dragging the card off the run notes
where it stopped. A worker session that works ten cards in a row therefore shows each card only its
own run. Several workers never mix, because each one is its own Claude Code session with its own
transcript.

### What it shows

The board server reads that byte range only while somebody has the tab open. It sends a snapshot of
the last 300 entries, then new lines over Server-Sent Events as Claude Code appends them; the stream
ends with the run. Tool output is cut at 4 KB, and errors are shown in red and expanded. Thinking,
system reminders and the prompts the worker was given are left out.

A card handed to a [project agent](#agents-give-a-card-to-a-specialist-) is worked by a subagent.
Claude Code writes a subagent's steps to their own file, `<session>/subagents/agent-<id>.jsonl`,
next to a `.meta.json` that names the Agent call that started it. The Session tab follows those
files too: a subagent's commands, reads and edits appear nested under its Agent call (collapsible,
*Subagent · N steps*), live and in the saved copy. A subagent started by a subagent is included.
Only subagents started during the card's own run are shown.

### History

Every run is kept, the same way results are. The latest run is always shown at the top, as
*Run N · Plan/Implement*. The runs before it are listed under **Earlier sessions**, newest first and
collapsed; each loads when you open it.

When a run ends, its entries are saved to `.ticketrail/sessions/<card>/<run>.json`: at most 2,000
entries, with output already cut. A finished run is read from that copy, so it outlives Claude
Code's own cleanup of old transcripts (after 30 days by default). When the card is claimed again,
the previous run moves into the card's `sessionHistory`. The last 20 runs are kept, and older
copies are deleted.

### Clearing

**Clear session**, at the top of the tab, asks once and then removes the card's `session` and
`sessionHistory` from its JSON file and deletes its folder in `.ticketrail/sessions/`. Claude
Code's transcript is not touched. The button is disabled while a run is still being written, and
the server refuses that case with 409.

### Settings

| Where | Key in `.ticketrail/config.json` | Default | What it does |
| --- | --- | --- | --- |
| Settings ⚙️ → Sessions → **Keep session history** | `keepSessions` | `true` | Save each finished run to `.ticketrail/sessions/` and build up history. Off: nothing new is saved; the tab still shows the current run from the live transcript while that exists. Copies already saved stay until cleared. |
| config file only | `liveSession` | `true` | Record where each run lives at all. Off: cards get no session and the tab doesn't appear. |

### Privacy

Everything stays on your machine. The server binds to localhost. It reads and copies transcripts
only from inside `~/.claude/projects` (or `$CLAUDE_CONFIG_DIR/projects`), whatever a task file
claims. Tool output can include anything a command printed, secrets included, so `ticketrail init`
adds `.ticketrail/sessions/` to `.gitignore`. Clear a card's session, or turn the settings above
off, if that matters for a project.

A [folder's memory](#a-folder-with-its-own-session-no-terminal-needed-) is shown only to a browser on the same machine, and
only for a session started in this project. Its summary stays in `.ticketrail/.runtime/`, which is not committed.

## The CLI

This is the whole contract between Claude and the board. The skill installed by `init`
teaches Claude to use it; you rarely need it yourself.

```
init [--port 4321] [--title] [--force]   create .ticketrail/ and install the Claude skill
serve [--port] [--open]                  run the board UI + API

next [--wait] [--timeout 500]    claim the top card of Implement, else Plan  -> JSON
wait [--timeout 0]               block until Plan/Implement has a card; never claims (0 = no limit)
  both take --worker <name> and --only <filter> for named workers, e.g.
  --worker fe --only label:frontend,type:bug   (label: agent: folder: type:, "none" allowed)
  --folder <name>: be that folder's own session, or main-session (the board starts these itself)
check <id>                       has the user pulled this card back?          -> JSON
log <id> "text" [--kind]         append to the card's activity feed
ask <id> "question" [--wait]     park on User Input, block for the answer     -> JSON
  [--option "A" --option "B|what B means"] [--multi] [--header "Topic"]   choices shown as buttons
plan <id> --file <plan.md>       store the plan, move to Planned
done <id> --file <summary.md>    store the result, move to Done
fail <id> "reason"               stop and hand the card back to the user
files <id>                       the card's attachments, with paths to open   -> JSON
context <id>                     the context files that apply to the card, in full
attach <id> <file>...            attach a file to the card
detach <id> <fileId>             remove an attachment

add "title" [--description] [--column] [--type] [--label] [--related] [--folder]
            [--agent] [--for <worker>]   create a card
list [--column] [--type] [--label] [--folder]   the board as JSON
show <id>                                one card as JSON
move <id> <column>                       move a card
label <id> --add x [--remove y]          edit a card's labels
derive <id>                              spawn a Feature card from a finished investigation
relate <id> <other>...                   link cards as context  (unrelate to remove)
folders                                  the board's folders as JSON
folder add "name" [--color] [--own-session]   create a folder  (rename, color, remove)
folder model <folder> <name>|default     the model of a folder's own session
folder fresh <folder> on|off             reset the session after each card, or let it remember them
folder session <folder> on|off|reset     run a folder in its own session, stop that, or start it fresh
file <id> <folder|none>                  put a card in a folder, or take it out
agents                                   the project's agents (.claude/agents) as JSON
assign <id> <agent|none>                 hand a card to an agent; the worker delegates it
send <id> <worker|none>                  only that named worker may claim the card
status                                   human-readable summary
projects [add|remove <path>]             boards the switcher offers

hook <pre-tool|notify|resume>            the Claude Code hooks; reads the hook JSON on stdin.
                                         Installed by init and next, not run by hand
```

Text arguments accept `--text "..."`, `--file <path>`, or `--file -` for stdin.

In a linked git worktree the CLI uses the main checkout's board, so workers in separate worktrees share
one. `TICKETRAIL_ROOT=<path>` points it at a board explicitly.

## Coming from PromptKanban

Ticketrail used to be called PromptKanban. Old boards keep working with no changes:

- A project that only has `.promptkanban/` is read in place. To switch it over, stop the board
  server and run `git mv .promptkanban .ticketrail` (plain `mv` if it isn't committed).
- The project list in `~/.promptkanban/projects.json` is copied to `~/.ticketrail/` the first
  time Ticketrail needs it.
- `PROMPTKANBAN_ROOT`, `PROMPTKANBAN_HOME` and `PROMPTKANBAN_MODEL` are still honoured when the
  `TICKETRAIL_…` variables are not set.
- Run `ticketrail init --force` to install the renamed skill and the `/ticketrail-start`,
  `/ticketrail-work` and `/ticketrail-add` commands. Then delete the old
  `.claude/skills/prompt-kanban/` and `.claude/commands/{start-kanban,kanban-work,kanban-add}.md`.

## Storage

One JSON file per card in `.ticketrail/tasks/`, holding its column, a fractional order key,
the plan, the activity feed, the chat, and the ids of any attached files (the bytes live beside
them in `.ticketrail/files/`). One file per card rather than one big array: two
independent writers on a single file lose updates, and per-card files give clean git diffs.

Deleting a card removes its file, its attachments and its saved sessions together, under the same
lock, after removing every link to it; see [Deleting a card](#deleting-a-card).

Every write goes through a `mkdir`-based lock and lands via `rename`, so the board stays
consistent when Claude and the browser act at the same moment. `next` claims a card under
that same lock, so two worker sessions never get the same one.

The chat's direct answers are ordinary entries in `messages`, with `chat`, `offer`,
`offerTaken` and `actions` (what the answer did to the card, with what undo needs).

Each card's Session tab data lives in two places. The card file holds a pointer: `session` (the
current run's transcript and byte range) and `sessionHistory` (earlier runs). The saved copies of
the runs' entries are in `.ticketrail/sessions/<card>/<run>.json`. See [The Session tab](#the-session-tab).

A chat message can carry a question's `options` (with `multiSelect`, `header`, and `group` for
questions asked together), and an answer the `choices` picked. A card held up by its worker's
terminal has a `waiting` note (`kind`, `text`, `at`), which only lasts while it sits on User Input.

Your [context files](#context-files) are in `.ticketrail/context/`, with their switches in its `settings.json`.

Commit `.ticketrail/tasks/` — the board is part of the project. `.locks/`, `.runtime/` and
`sessions/` are ignored; the session copies can contain anything a command printed.

## Development

```bash
npm install
npm run build      # bundles the CLI to dist/cli.js and the UI to dist/web
npm test           # store, ordering and UI render tests
npm run dev:server # API on :4321
npm run dev:web    # Vite on :5173, proxying /api
```

`dist/` is committed so a fresh clone is installable without a build step. Run `npm run build`
and commit the result along with any source change. (It can go back to being gitignored once
the package is published, since `prepublishOnly` builds the tarball.)

Run from a checkout, `init` notices the CLI is not in `node_modules` and points the generated
skill at `node <checkout>/dist/cli.js` instead of `npx ticketrail` — so a board you create
while hacking on this works with nothing installed. Those generated files under `.claude/` hold
that absolute path, which is why they are gitignored.

## License

Copyright 2026 Marc Porst. Licensed under the [Apache License 2.0](LICENSE).

"Ticketrail" and the Ticketrail logo identify this project. The license does not grant
permission to use them for modified versions (Apache-2.0, section 6).
