import { openEnded } from './stop.ts';
import * as zh from './patterns-zh.ts';
/** What the captain says in English. It speaks for itself, so “I” is the captain and “the AI” is the one working on a computer. */
import { list } from '../../text/format.ts';
import type { say } from './words-zh.ts';

export const fallbackEn = {
  littleProgress: 'The AI made barely any progress before stopping each time.',
  noProgress: 'The AI stopped before doing any work each time.',
  duplicate: (item: string) => `“${item}” appears twice in the list`,
  source: 'where the numbers in the answer came from',
  keepFiles: 'Keep all files',
  missing: (names: string[]) => `Missing files: ${list(names)}`,
  missingCount: (count: number) => count === 1 ? '1 file is missing' : `${count} files are missing`,
  mismatch: 'One item doesn’t meet the requirements.',
};

const quoted = (names: string[]) => list(names.map(name => `“${name}”`));
const though = (but: boolean) => but ? ', though' : '';
const done = (titles: string[], but: boolean) => `${quoted(titles)} ${titles.length > 1 ? 'are' : 'is'} already done${though(but)}, so I left ${titles.length > 1 ? 'them' : 'it'} as is.`;
/** Parts the model writes may or may not end with a full stop. */
const bare = (text: string) => text.replace(/[。.]$/, '');
const sentence = (text: string) => /[?!]$/.test(text) ? text : bare(text) + '.';
/** The question asked before a step, turned back into the step itself. An address in it may hold a “?” of its own. */
const step = (question: string) => bare(question.replace(zh.possibleSubmission, '').replace(/^Allow the AI to /, '').replace(/\?(?: (?:This|The|It) [\s\S]*)?$/, '')
  .replace(zh.password, 'enter the password')
  .replace(zh.enter, 'press $1Enter')
  .replace(zh.unnamedButton, 'click a button with no text')
  .replace(zh.submitForm, 'submit the form')
  .replace(/（(.+)）$/, ' ($1)'));

export const english: typeof say = {
  passed: (title, summary, unsure) => `“${title}” is done, and I’ve checked it. ${sentence(summary)}${unsure ? ` One thing I couldn’t confirm: ${bare(unsure)}. Please take a look.` : ''}`,
  accepted: (title, unchecked) => `I’ve accepted “${title}” as you asked. ${unchecked ? 'It hasn’t been checked' : 'It didn’t pass my check'}, so please take a look yourself.`,
  acceptedShort: unchecked => unchecked ? 'You accepted this without a check' : 'You accepted this even though it didn’t pass the check',
  acceptedUnsure: 'whether everything in it is right',
  allDone: (n, unsure = [], accepted = []) => `${n === 2 ? 'Both' : `All ${n}`} tasks are done. ${accepted.length ? `You accepted ${quoted(accepted)} yourself.${accepted.length < n ? ' I checked the rest.' : ''}` : n === 2 ? 'I checked both.' : 'I checked every one.'}${unsure.length ? ` I couldn’t confirm everything in ${quoted(unsure)}. The details are under ${unsure.length > 1 ? 'each' : 'the'} result, so please take a look.` : ''}`,
  back: (title, wrong) => `I checked “${title}” and sent it back. ${sentence(wrong)}`,
  backTwice: (title, wrong) => `“${title}” still isn’t right after two rounds of changes. ${sentence(wrong)} What would you like to do?`,
  noFile: names => `I couldn’t find ${quoted(names)}. Save ${names.length > 1 ? 'the files in the work folder with exactly those names' : 'it in the work folder with exactly that name'}.`,
  noFileShort: names => `${quoted(names)} ${names.length > 1 ? 'are' : 'is'} missing`,
  cannotCheck: (title, why) => `“${title}” is finished, but I couldn’t check it.${why ? ' ' + sentence(why) : ''} Do you want to accept it and look it over yourself?`,
  nothingYet: title => `“${title}” finished without producing any files, so there’s nothing for me to check. What would you like to do?`,
  nothingToTake: title => `“${title}” hasn’t produced any files yet, so there’s nothing to accept. You can send it back or cancel the task.`,
  accept: ['Accept as is', 'Send it back', 'Cancel task'],
  allow: ['Allow', 'Don’t allow'],
  goOn: ['Continue', 'Cancel task'],
  gone: ['Do it anyway', 'Cancel task'],
  goneText: (title, file) => `This task needs “${file}” from “${title}”, which was canceled. Do it anyway?`,
  submitted: what => `The AI may already have done this: ${step(what)}. Trying again could do it twice. Do it anyway?`,
  fromStart: 'If you try again, it’ll start from the beginning.',
  limitLost: computer => `This task hit its time or cost limit, so I paused it to ask you. ${computer ? `${computer} has had a problem` : 'DeskMuster has restarted'} since then, so it can’t pick up where it left off. If you try again, it’ll start from the beginning.`,
  limit: (minutes, usd, at) => `This has taken ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} and cost ${usd < 0.01 ? 'less than $0.01' : '$' + usd.toFixed(2)} so far, which is more than most tasks need, so I’ve paused it. ${at ? `It’s on step ${at.n} of ${at.all}, “${at.text}”.` : 'It isn’t finished yet.'} Do you want it to continue?`,
  notGiven: computer => `I couldn’t assign this to ${computer}, so it hasn’t started. Try again, and if that doesn’t work, quit DeskMuster and open it again.`,
  failed: {
    stuck: 'It tried several times without getting anywhere, so I stopped it. If you try again, it’ll start from the beginning.',
    model: 'The AI model isn’t responding properly, so I stopped the task. You can try again in a few minutes. It’ll start from the beginning.',
    budget: 'Your account with the model provider is out of credits, so I stopped the task. Add more, then try again. It’ll start from the beginning.',
    unknown: 'It stopped partway through, and I couldn’t tell why. If you try again, it’ll start from the beginning.',
  },
  answered: 'OK, I’ll go with that.',
  held: 'Got it. I’ll pass that on when you hand it back.',
  told: computer => `OK, I’ve told ${computer}.`,
  queue: (n, computers) => n > computers ? 'It’s in the queue. The next available computer will take it.' : 'I’m assigning it now.',
  assigned: (title, to, waits, stopped) => !to ? `“${title}” will go to the next available computer.`
    : `“${title}” is assigned to ${to.computer}${to.state === 'failed' ? ', but that computer couldn’t start. Select Try again on its screen first.'
      : ` and will start ${waits ? `once “${waits}” is done` : to.state === 'off' ? 'once it’s on' : to.behind ? `after “${to.behind}”` : to.held ? 'when you hand it back' : stopped ? 'once tasks resume' : 'now'}.`}`,
  promoted: (title, waits) => `“${title}” is at the top of the queue. ${waits ? `It’ll start once “${waits}” is done.` : 'It’s up next.'}`,
  cancelled: (title, computer) => `“${title}” has been canceled.${computer ? ` Unfinished files are still on ${computer}.` : ''}`,
  retry: title => `Starting “${title}” over from the beginning.`,
  more: title => `Continuing “${title}”.`,
  handBack: 'I’ll have the AI look at what you changed and pick up from there.',
  removed: computer => `${computer} has been deleted.`,
  moved: (computer, title) => `${computer} ran into a problem${title ? `, so I’ll start “${title}” over` : ''}.`,
  stopped: computer => `${computer} shut down unexpectedly. To keep using it, go to All computers and select Try again.`,
  online: 'You’re back online, so your tasks are running again.',
  keyNotTaken: 'The new key wasn’t accepted, so I’m still using the old one.',
  keyNotChecked: 'I can’t check the new key while you’re offline, so I’m still using the old one. Enter the new key again once you’re back online.',
  keyUnreadable: 'I can’t read your saved key right now. I’ll keep trying, or you can enter it again.',
  keyNotSaved: 'The key works, but it couldn’t be saved. You’ll need to enter it again next time you open DeskMuster.',
  keyGood: 'The key works, so your tasks are running again.',
  did: {
    created: names => `I created ${list(names)}`,
    sent: title => `I assigned “${title}”`,
    cancelled: title => `I canceled “${title}”`,
    stopping: title => `“${title}” is stopping`,
    hinted: title => `I passed your instructions on to “${title}”`,
    changed: title => `I updated “${title}”`,
    opened: computer => `I turned on ${computer}`,
    closed: computer => `I shut down ${computer}`,
  },
  bossHalf: (why, status, did, left, part) => {
    const [reason, next] = why === 'limit' ? ['Planning reached the spending limit.', 'Choose a cheaper model, then ']
      : why === 'unreachable' ? ['The model didn’t respond within five minutes.', 'In a few minutes, ']
      : why === 'full' ? ['I couldn’t record the cost. Your disk may be full.', 'Free up some space, then ']
      : why === 'refused' ? status === 413 ? ['The message was too long.', 'Attach the longer part as a file, then ']
        : [`The model rejected the request (error ${status}).`, 'Choose another model, then ']
      : ['I couldn’t follow part of your request.', 'Try rewording it and '];
    return [reason, ...did.map(x => x + '.'), left.length ? `Still pending: ${quoted(left)}.` : '', part ? 'Anything else in that message is still pending.' : '', next + 'send only what’s left.'].filter(Boolean).join(' ');
  },
  bossLimit: 'Planning alone used up the spending limit, so I stopped before assigning anything. Choose a cheaper model or simplify the request, then send it again.',
  bossRefused: status => status === 413 ? 'That was too long for the model, so nothing’s been assigned. Send it in several messages, or attach the long part as a file.'
    : `The model rejected the request (error ${status}), so nothing’s been assigned. Choose another model or word it differently, then send it again.`,
  bossFull: 'I couldn’t record what this would cost, probably because the disk is full, so I stopped before using the model. Nothing’s been assigned. Free up some space and send it again.',
  bossDown: 'I waited five minutes and the model never responded, so nothing’s been assigned. Send it again in a few minutes.',
  uncheckedWhy: (why, status) => why === 'refused' ? (status === 413 ? 'It was too long for the model' : `The model rejected the request (error ${status})`)
    : why === 'full' ? 'The cost couldn’t be recorded, probably because the disk is full' : why === 'unreachable' ? 'The model never responded' : why === 'limit' ? 'The check hit its spending limit' : '',
  lost: (computer, threeMinutes) => `${computer} hasn’t responded${threeMinutes ? ' for three minutes' : ''}. You can try the task again from the beginning or cancel it. Either one restarts the computer.`,
  restarted: computer => `${computer} didn’t respond for three minutes, so I restarted it.`,
  cannotTake: computer => `${computer} isn’t responding, so I can’t tell if the AI has stopped, and you can’t take over yet. Trying the task again or canceling it will restart the computer.`,
  keptOn: (computer, but = true) => `You’re using ${computer}${though(but)}, so I left it on.`,
  noRoomAgain: names => `There wasn’t enough memory to start ${list(names)} this time. Close some other apps, then go to All computers and select Start.`,
  attached: names => ` (Attached files are in the work folder: ${names.join(', ')})`,
  notPut: names => `I couldn’t copy ${quoted(names)} to the computer, so your message hasn’t been passed on yet. Try sending it again.`,
  askYou: (titles, but = true) => `${quoted(titles)} still ${titles.length > 1 ? 'need' : 'needs'} your input${though(but)}. Open ${titles.length > 1 ? 'each task' : 'the task'} to answer.`,
  alreadyDone: (titles, but = true) => done(titles, but) + ' If you’d like changes, tell me what they are and I’ll start a new task.',
  leftDone: (titles, but = true) => done(titles, but),
  alreadyBegun: (titles, but = true) => `${quoted(titles)} ${titles.length > 1 ? 'are' : 'is'} already under way${though(but)}, so ${titles.length > 1 ? 'their order and computers' : 'its order and computer'} haven’t changed.`,
  stillGoing: (titles, but = true) => `${quoted(titles)} ${titles.length > 1 ? 'aren’t' : 'isn’t'} finished yet${though(but)}, so I didn’t start ${titles.length > 1 ? 'them' : 'it'} over.`,
  busyOn: (computer, title, but = true) => `${computer} is still working on “${title}”${though(but)}, so I left it on. To shut it down now, cancel that task first.`,
  neededOn: (computer, but = true) => `${computer} is needed for the task you just gave me${though(but)}, so I left it on. Ask me again once it’s done.`,
  shutForRemoval: computer => `I shut down ${computer} for you. To remove it, open ${computer} and click Delete.`,
  unsure: part => `I’m not sure what to do about “${part}”. Could you clarify?`,
  closedToo: computer => `I shut down ${computer} as you asked.`,
  openedToo: computer => `I started ${computer} as you asked.`,
  notYetOn: (computer, but = true) => `${computer} is still starting up${though(but)}, so I left it on. Ask me again once it’s ready.`,
  noMeasureAgain: names => `I couldn’t check how much memory was free, so I didn’t start ${list(names)}. Try again in a bit by selecting Start in All computers.`,
  looked: 'I took a look.',
  folder: 'the work folder',
  where: (name, title) => title ? `“${title}” on ${name}` : name,
  confused: 'I didn’t quite get that. Could you put it another way?',
  cannotOpen: (why, n) => `${{
    full: 'The disk is full, so your earlier tasks and messages can’t be opened. Free up some space and they’ll open automatically.',
    newer: 'Your earlier tasks and messages were saved by a newer version of DeskMuster, and this one can’t open them. Install the newer version again.',
    busy: 'Another program is using your earlier tasks and messages. They’ll open automatically once it’s done.',
    other: 'Your earlier tasks and messages can’t be opened right now. Restart Windows and open DeskMuster again.',
  }[why]} Nothing in them has changed.${n > 1 ? ` I’ve tried to open them ${n} times.` : ''}`,
  cannotCheckDeed: (title, why) => `I couldn’t verify “${title}”. ${why ? sentence(why) + ' ' : ''}Would you like to check it yourself?`,
  stillUnsure: (title, right, dark, where) => `I couldn’t verify everything for “${title}”. ${right.length ? 'I confirmed ' + list(right) + '. ' : ''}I couldn’t confirm ${list(dark)}. ${where ? 'You can check on ' + where + '. ' : ''}Accept it as is?`,
  showAgain: title => `I’ve asked the AI to open the result of “${title}” so I can check it.`,
  showNote: 'Asked the AI to open the result for another check',
  maybeTwice: (title, why, where) => `“${title}” may have been submitted twice. ${sentence(why)} Please check for duplicates${where ? ' on ' + where : ''}. Accept it as is?`,
  sentMore: (more, allowed) => `The AI submitted ${more} times${allowed ? ' instead of ' + allowed : ' when it was only asked to show the result'}.`,
  twiceShort: 'Accepted despite a possible duplicate',
  acceptedTwice: title => `I’ve accepted “${title}” as you asked. Please check for duplicates.`,
  page: 'Web page',
  seenAt: (pages, at) => 'Checked ' + list(pages) + ' on ' + at.toLocaleDateString('en-US') + '.',
  goneAnswer: title => `This task needs an answer from “${title}”, which was canceled. What should I do?`,
  goneFollow: title => `This task was meant to follow “${title}”, which was canceled. What should I do?`,
  finished: (title, files, left, no, also) => [
    no != null ? `“${title}” ended. ${no}`.trimEnd() : `“${title}” is done.`, no != null ? '' : also,
    files.length ? 'Files saved by the AI include ' + list(files) + '.' : '',
    left ? `I couldn’t retrieve ${left === 1 ? 'one other file' : left + ' other files'} from the computer.` : '',
  ].filter(Boolean).join(' '),
  finishedAll: (n, no = []) => no.length ? `All ${n} tasks ended. ${quoted(no)} skipped the steps you declined.` : `All ${n} tasks are done.`,
  missed: steps => `I didn’t complete ${quoted(steps.slice(0, 3))}${steps.length > 3 ? ' or some other steps' : ''}.`,
  notSeen: files => `I couldn’t find ${list(files)}.`,
  leftOut: 'The step you declined was skipped.', finishedShort: 'Done',
  leftRefused: titles => `${quoted(titles)} already ended. The steps you declined were skipped. I left those tasks as they were.`,
  notFetched: (title, computer, no) => `“${title}” ${no != null ? ('ended. ' + no).trimEnd() : 'is done.'} I couldn’t retrieve the result. You can still open it on ${computer}.`,
  sent: (titles, computers, free) => {
    const many = titles.length > 1, names = quoted(titles);
    if (!computers) return `I’ve noted ${names}. Create a computer to get started.`;
    if (!many) return free ? `I’ve assigned ${names}.` : `I’ve queued ${names} for the next available computer.`;
    return `I’ve assigned ${titles.length} tasks, ${names}. ${computers === 1 ? 'They’ll run one at a time.' : 'They’ll start as computers become available.'}`;
  },
  deedAgain: text => text.replace(/start over|start from the beginning/gi, 'check what’s already been done before continuing'),
  took: ms => {
    const m = Math.floor(ms / 60_000), h = Math.floor(m / 60);
    return m < 1 ? 'less than a minute' : h ? h + ' hr' + (m % 60 ? ' ' + m % 60 + ' min' : '') : m + ' min';
  },
  steadySum: (took, far, did) => 'Ran for ' + took + (far ? '. Last activity was “' + bare(far) + '”' : did ? ` with ${did} ${did === 1 ? 'action' : 'actions'}` : ''),
  heard: { stopped: title => `I’ve stopped “${title}”.`, passedOn: title => `I’ve passed that along to “${title}”.` },
  steadyStopped: (title, sum) => `“${title}” stopped. ${sentence(sum)}`,
  steadyReached: (title, until, sum) => `“${title}” stopped after reaching “${until}”. ${sentence(sum)}`,
  byCalls: (title, n) => `There’s no listed price for the model used for “${title}”, so I can’t set a spending limit. I’ll pause and ask every ${n} calls.`,
  callLimit: (title, n, tokens) => `“${title}” has used ${n} model calls${tokens === null ? '' : ` and ${tokens} tokens`}. Keep going?`,
  steadyLimit: (title, took, usd) => `“${title}” has run for ${took} and cost $${usd.toFixed(2)}. I’ve paused it at your spending limit. Keep going?`,
  steadyStart: (title, until, usd) => `“${title}” will run until ${openEnded(until) || zh.userStop.test(until) ? 'you say stop' : until}. I’ll pause and ask at $${usd}. You can change the limit anytime.`,
  steadyUntil: (title, until) => `I’ll stop “${title}” at “${until}”.`,
  steadyBudget: (title, usd) => `I’ll pause “${title}” and ask at $${usd}.`,
  blind: (title, why) => why === 'limit' ? `I’ve reached the limit for progress checks on “${title}”. I’ll still check the result.` : `I couldn’t see how “${title}” was going. It’s still running. I’ll check again.`,
  steadyBlind: (title, until) => `I can’t tell if “${title}” reached “${until}”, so I’ve paused it. Please check the screen. Keep going?`,
  behindSteady: (title, computer, by) => `“${title}” is waiting for “${by}” on ${computer}. You can stop that task or start another computer.`,
  stoppedPlanning: sent => sent ? 'I won’t assign any more tasks. The ones I’ve assigned are still running.' : 'I’ll leave that request for now.',
  stoppedAnyway: (title, did = []) => `I’ve stopped “${title}”. ${did.map(x => x + ". ").join("")}I couldn’t follow the rest of your message. Could you repeat just that part?`,
  steadyFails: text => `I couldn’t resume after three attempts. ${sentence(text)} Try again?`,
  steadyMoved: (computer, title) => `${computer} had a problem.${title ? ' “' + title + '” will resume on another computer.' : ''}`,
  steadyNews: (title, news) => `“${title}” — ${sentence(news)}`,
  cancelledDeed: (title, computer, files) => `I’ve canceled “${title}”.${computer ? (files ? ' Files are under Canceled.' : '') + ' Actions already taken haven’t been undone.' : ''}`,
  retryDeed: title => `I’ll retry “${title}” after checking what’s already been done.`,
  aside: names => ` I moved ${quoted(names)} to the Previous work folder on that computer.`,
  asideAlone: (title, names) => `I’ve restarted “${title}” and moved ${quoted(names)} to the Previous work folder on that computer.`,
  movedDeed: (computer, title) => `${computer} had a problem.${title ? ' I’ll check progress before retrying “' + title + '”.' : ''}`,
  lines: { saving: 'Retrieving results', again: 'Continuing', round: 'Checking whether to continue', next: 'Starting the next round', ending: 'Stopping', reviewing: 'Being checked', starting: 'Reading the task', asking: 'Answering a question from the AI', waiting: 'Waiting for the AI to stop' },
  step: { refused: 'The step you declined was skipped', review: 'Check the result', yours: 'Needs your input' },
  question: title => `“${title}” needs your input. `,
  revise: reason => `${sentence(reason)} Sent back for changes.`,
  first: title => `You asked me to check with you first. What should I know before I assign “${title}”?`,
};
