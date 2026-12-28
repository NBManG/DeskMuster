/** Keep the same steps, timing and screens in both demo languages. */
import { RECIPES, type Recipe, type RecipeName, type RecipeStep } from './recipes-zh.ts';

export const request = 'We’ve got 20 clients coming next Wednesday. Can you clean up the attached guest list, put together an itinerary and a shopping list, and compare three nearby restaurants that can seat everyone?';
export const deposit = 'Harvest Kitchen requires a $500 deposit. Should I keep it on the shortlist?';
export const choices = ['Keep it', 'Leave it out'];
export const split = 'I’ll remove duplicates first, then assign the other three tasks to separate computers.';
export const customers = 'Guests.xlsx';

export function lunch(includeDeposit: boolean): string {
  const extra = includeDeposit ? ' | Harvest Kitchen' : '';
  return `# Book Riverside

It’s a 15-minute walk from Building B. The private room has two tables for 12. Confirm the headcount on Tuesday.

| | Riverside | The Copper Elm${extra} |
| --- | --- | ---${includeDeposit ? ' | ---' : ''} |
| Per guest | $38 | $46${includeDeposit ? ' | $42' : ''} |
| Distance | 0.7 mi | 2.1 mi${includeDeposit ? ' | 1.4 mi' : ''} |
| Seats | 24 | 30${includeDeposit ? ' | 26' : ''} |
| Deposit | None | None${includeDeposit ? ' | $500' : ''} |
| Parking | Drop-off only | Bus parking${includeDeposit ? ' | 6 cars' : ''} |

${includeDeposit ? 'Harvest Kitchen needs a $500 deposit at booking.' : 'I left Harvest Kitchen out because of the $500 deposit.'}`;
}

function example(key: RecipeName, title: string, brief: string, steps: (string | Omit<RecipeStep, 'secs' | 'shot'>)[],
  file: string, summary: string, input?: string): Recipe {
  const base: Recipe = RECIPES[key];
  return {
    ...base, title, brief, summary,
    ...(key === 'food' ? { answer: lunch(false) } : {}),
    steps: base.steps.map(({ secs, shot }, i) => {
      const s = steps[i]!;
      return { secs, shot, ...(typeof s === 'string' ? { text: s } : s) };
    }),
    ...(input && base.uses ? { uses: base.uses.map(f => ({ ...f, name: input })) } : {}),
    makes: base.makes && { ...base.makes, name: file },
  };
}

export const samples: Record<RecipeName, Recipe> = {
  names: example('names', 'Clean up the list', 'Remove duplicates from the guest list.',
    ['Read the column headings', 'Match names and phone numbers', 'Remove duplicates and save'],
    customers, '20 guests, 3 duplicates removed'),
  plan: example('plan', 'Plan the visit', 'Fit the day’s schedule for all 20 visitors on one page.',
    ['Add a title and date', 'Plan the morning', { text: 'Plan the afternoon', note: 'Lunch at Riverside for now. Office 3 is checking the options.' }, 'Add safety reminders', 'Proofread and save'],
    'Itinerary.docx', 'Seven stops with no overlaps', customers),
  buy: example('buy', 'List supplies', 'Work out how many badges, folders, bottles of water, hard hats and gifts to buy and what they’ll cost.',
    ['List items and quantities', 'Look up prices and calculate subtotals', 'Add two spares per item',
      'Calculate the total', 'Save the spreadsheet'],
    'Supplies.xlsx', '7 items, $2,552 in total', 'Logo.png'),
  food: example('food', 'Compare restaurants', 'Compare cost per person, distance and parking for three restaurants that seat 20.',
    ['Find restaurants that can seat 20', 'Check prices, distance and parking', { text: 'Compare restaurants', ask: { text: deposit, options: choices } }, 'Save the comparison and recommendation'],
    'Restaurants.docx', 'Riverside is the best fit and doesn’t require a deposit'),
  park: example('park', 'Book parking', 'Register the tour bus and three cars on the visitor portal.',
    ['Open the visitor portal', 'Enter the date and time', 'Enter vehicle counts', { text: 'Submit and save receipt', sends: 'The parking request may have gone through. Trying again could create a second booking. Try again?' }],
    'Receipt.png', 'Booked four spaces'),
  welcome: example('welcome', 'Draft a speech', 'Write a two-minute welcome for the visiting clients.',
    ['Read the itinerary', 'Welcome the guests and introduce the visit', 'Close with a safety reminder', 'Proofread and save'],
    'Welcome.docx', 'About two minutes'),
  seats: example('seats', 'Plan seating', 'Seat 20 clients around the table and four staff members by the screen.',
    ['Draw the room and table', { text: 'Seat the visitors', line: 'Seating guest 17' }, 'Add the four staff seats and save'],
    'Seating.xlsx', '20 visitors and 4 staff'),
  split: example('split', 'Split by supplier', 'Make separate lists for the print shop, safety supplier and supermarket.',
    ['Group items by supplier', 'Calculate totals and save each list'],
    'Supplier lists', 'One list for each supplier'),
  english: example('english', 'Translate itinerary', 'Translate the finished itinerary into English.',
    ['Read the itinerary', 'Translate each section', 'Add times and locations'],
    'Itinerary (EN).docx', 'Seven sections translated, all times match'),
};
