<div align="center">

<img src=".claude-plugin/icon.png" width="88" alt="">

# Limits countdown

Your Claude limits above the prompt, messages sent later, and Claude at work while you sleep.

**English** · [Русский](README.ru.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/band-dark.png">
  <img src="docs/band-light.png" width="760" alt="The band above the prompt: session, week and context gauges with six buttons">
</picture>

</div>

A mod for [Claude Code](https://claude.com/claude-code). It works in the terminal and in the Code tab of Claude Desktop. The interface is in Russian.

## Install

```
/plugin install limits-countdown --marketplace ntilte/claude-limits-countdown
```

Then type `/reload-plugins` in the chats that are already open. You need a Claude Code that supports mods (tested on 2.1.358).

## What it does

| | |
| --- | --- |
| **Limits** | Time left until the session and the week reset, the same in every chat. Hover to see the exact time. |
| **Context** | How full the window is, with a button to compact it. |
| **Send later** | Messages that go at a set time, once Claude is done, or after a reset. Screenshots too. |
| **Usage** | Tokens spent and left, and a warning when the limit itself has changed. |
| **Permissions** | A lock that shows what Claude may do and opens the list of modes. |
| **Night mode** | One press of ☾, and Claude works alone until morning. |

## Send later

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/queue-dark.png">
  <img src="docs/queue-light.png" width="440" alt="Two messages in the queue">
</picture>

Write a message, press the clock and pick when it goes: once Claude is done, in 30 minutes, 1 or 2 hours, after the reset, or at a time of your own (`90`, `2ч`, `1ч30м`).

- Several messages wait in a queue and go in order, each as a task of its own. Hover to read one in full.
- If the limit is spent when a message is due, it waits for the reset.
- Cancelling puts the text back into the prompt box.
- With a screenshot, pick the time first and then send the message. If the text was written before that, press Enter once more to add the picture.
- Claude Code marks every message a mod holds back with “Prompt blocked by a hook”. That is not an error.

| Command | |
| --- | --- |
| `/later 2ч text` | in two hours |
| `/later потом text` | once Claude is done |
| `/later сброс text` | after the reset |
| `/later` | the queue |
| `/later отмена` | cancel everything |

## Usage

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/spent-dark.png">
  <img src="docs/spent-light.png" width="440" alt="Tokens spent in the session and the week, new and re-read">
</picture>

Anthropic does not publish the size of a limit, only the percentage used. The mod adds up what all Claude Code chats on this computer spend and divides it by how far the percentage moved.

- New tokens are what Claude read for the first time and wrote. Re-read ones are the conversation, which it reads again at every step. After a long break the whole conversation counts as new once.
- The columns are the sizes of past limits, the coloured one is the present limit. Hover over a card for details.
- Sizes are compared in dollars at API prices, because a re-read token costs about a tenth of a new one. You are not charged this money.
- Comparing starts after three sessions or one week. A change of about 1.5 times is reported on its own.
- Claude on the web, on a phone or on another computer spends the same limit unseen, so the limit then looks smaller than it is.

## When a limit runs out

Claude is told about the limit only near its end, so that it does not hurry through the work.

- From 90% of the session (95% of the week) it hears that this is no deadline: keep the quality and save as you go.
- From 96% it finishes the current step, writes what is done and what is left, and pauses. A minute after the reset the mod asks it to go on, with a full limit.

The mod does this in every chat. To keep one waiting for you instead, turn “Continue after a limit” off in its settings.

## Permissions

The lock shows the mode of the chat; an open orange one means full access. A mod cannot change the mode, Claude Code allows only you to do that. A press puts `/permissions` into the empty prompt box: press Enter and pick. In Claude Desktop, Ctrl+Shift+M opens the same list.

## Night mode

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/night-dark.png">
  <img src="docs/night-light.png" width="440" alt="What happened overnight and the questions left">
</picture>

Press ☾ before you go to bed. It works in the chat where you pressed it.

- **Limits.** Claude goes on a minute after the reset. After a passing API error it tries again, less and less often.
- **Questions.** Claude decides for itself and keeps a numbered list of questions for the morning. Anything irreversible that you did not ask for goes on that list.
- **Permissions.** Requests are answered with a no, so that a card does not hold the work up. The mod never says yes for you.
- **Stops.** If Claude stops halfway, it is sent on until it writes ГОТОВО (“done”).

For the first hour you can still add tasks. After that your first message ends the mode. Claude hears about the switch only with its next request, so pressing the button back and forth adds nothing to the context.

## Settings

The ⚙ settings belong to one chat and survive a restart.

- **Continue after a limit:** on from the start. Turned off, the work goes on by itself only in night mode.
- **Weekly cap:** past 80, 90 or 95% of the week the mod continues nothing on its own.

## Good to know

- Everything works only while the app is open and the computer is awake.
- After Stop, Claude Code lets no mod send anything until you write yourself.
- The mod gives up after two stops in a row with nothing done, 50 nudges or 50 continuations.
- Nothing is sent to the internet. The queue, settings and night questions are kept on your disk, and chats left untouched for a month are forgotten.

## Development

```
claude plugin test .
claude plugin validate .
```

`hooks/` holds the mod, `tests/` its tests, `types/` the values it keeps.
