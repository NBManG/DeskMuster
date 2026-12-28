// A second condition, such as “or after five rounds”, still needs a progress check.
export const openEnded = (text: string) => /^(?:until\s+)?(?:(?:I|you)\s+say|the user\s+says)\s+stop[.]?$/i.test(text.trim());

// Only act on a leading instruction if the captain could not parse the whole message.
export const startsWithStop = (text: string) => /^(?:please )?stop(?: now| this task)?(?:[,.!]\s+| and )/i.test(text.trim());
