# Trying desktop control on a Mac

Agents cannot control other apps on macOS yet (SPEC, rule 23). The code is there, but nobody has used it on a real Mac, so it stays off until someone has. This page is for that person. Use macOS 14 or newer, and have no work open that a wrong click or key could harm.

To start with it: quit Skanda, then end the part that keeps running with `pkill -f Skanda.app/Contents/Resources/core` (this ends every open chat), then run `open --env SKANDA_TRY_MAC_DESKTOP=1 -a Skanda`. Settings then says which permission is missing. Allow Skanda in System Settings > Privacy & Security, under Accessibility and under Screen & System Audio Recording, and quit, end and start it again in the same way. Switch on control of the desktop in Settings; each chat still asks. An update of Skanda may need both permissions again.

Check in this order, and stop at the first step that fails:

1. **Stop key.** Allow a chat, then press Ctrl+Option+Esc with another app in front. Control ends at once and the mark goes. Repeat it with an app in full screen, while the agent types, and with the cursor in a password field.
2. **Mark.** It is on every screen, above every app, also in full screen and after a change of desktop. A click on it reaches what is below, and the keyboard stays where it was.
3. **Places.** On a Retina screen, and on a second screen to the left of the main one or above it, ask for a click on a small button. It lands on that button.
4. **TextEdit.** Ask for a click in a new document and for the text `Hello, ÄÖ € 😀`. It arrives whole. Then ask for Cmd+A, a double click and a few steps of the wheel down.
5. **Keys let go.** Stop while the agent types or presses Cmd+A. Then type and click yourself: no modifier and no button is still held.
6. **Lock screen.** Lock the screen while a chat has control. After you unlock it, control has ended.
7. **End of time.** Allow a chat and wait 15 minutes. Mark and control go.
8. **Missing permission.** Take one of the two away and start again as above. Settings names it, macOS asks nothing, and no chat gets control.
9. **Skanda itself.** Ask for a click in the window of Skanda, in its menu at the top of the screen, and for a key while it is in front. All are refused.
10. **Without the window.** Close the window of Skanda while a chat has control. Pictures and clicks still work, or fail with a plain sentence.

Write what happened in [issue #28](https://github.com/TanKaizokuO/Skanda-Multi_Agent_Terminal/issues/28), with the version of macOS and the screens. To go back, quit Skanda, end the core as above, and start it in the usual way.
