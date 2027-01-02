# Trying desktop control on a Mac

Agents cannot control other apps on macOS yet (SPEC, rule 23). Tests use the real thing on GitHub's Macs, but those have one plain screen, no keyboard and both permissions from the start. The rest needs a person with a Mac, and it stays off until someone has checked it. Use macOS 14 or newer, and have no work open that a wrong click or key could harm.

To start with it: quit Skanda, then end the part that keeps running with `pkill -f Skanda.app/Contents/Resources/core` (this ends every open chat), then run `open --env SKANDA_TRY_MAC_DESKTOP=1 -a Skanda`. Settings then says which permission is missing. Allow Skanda in System Settings > Privacy & Security, under Accessibility and under Screen & System Audio Recording, and quit, end and start it again in the same way. Switch on control of the desktop in Settings; each chat still asks. An update of Skanda may need both permissions again.

Check in this order, and stop at the first step that fails:

1. **Stop key.** Allow a chat and have the agent type into TextEdit. Press Ctrl+Option+Esc on the keyboard. Control ends at once, the mark goes, and no key or button is still held when you type and click yourself.
2. **Lock screen.** Lock the screen while a chat has control. After you unlock it, control has ended. Do the same with a change to another user.
3. **Permissions.** Take one of the two away and start again as above. Settings names it, macOS asks nothing, and no chat gets control.
4. **Skanda itself.** Ask for a click in the window of Skanda, in its menu at the top of the screen, and for a key while it is in front. All are refused.
5. **Places.** On a Retina screen, and on a second screen to the left of the main one or above it, ask for a click on a small button. It lands on that button.
6. **Mark.** It is on every screen, below the camera of a MacBook, and stays there after a change of desktop, in Mission Control and when a screen is added or taken away.
7. **Without the window.** Close the window of Skanda while a chat has control. Pictures and clicks still work, or fail with a plain sentence.
8. **Your own hands.** Move the mouse and hold Shift while the agent types. What it types stays right, and your keys work. Then let it type with a Japanese or Chinese input method switched on.
9. **Later.** macOS may ask again after some weeks whether Skanda may record the screen. Control goes on after you allow it.

Write what happened in [issue #28](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/issues/28), with the version of macOS and the screens. To go back, quit Skanda, end the core as above, and start it in the usual way.
