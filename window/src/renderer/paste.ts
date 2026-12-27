/** Pasted text without the escape character, which could end a paste early and run what follows. */
export const cleanPaste = (text: string): string => text.replaceAll('\x1b', '')

/** How many lines a paste would run at once in a shell that did not ask to be told about pastes. */
export const pastedLines = (text: string): number => text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').length
