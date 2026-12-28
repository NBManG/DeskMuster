// rehearsal.py checks the contents of the files named in these requests.
export interface Scene {
  say: string;
  files: string[];
  answers: { when: RegExp; say: string }[];
  mustAsk: boolean;
  tasks: number;
}

export const scenes: Record<string, Scene> = {
  a: {
    say: 'Create two office computers. I need three files for our training session. '
      + 'First, clean up the attached registration sheet. For each employee ID, keep the earliest entry. Keep the ID, name, department and registration time columns. Save it as “Roster” in Excel. '
      + 'Second, use the finished roster to count people by department and give me an overall total. Save it as “Headcount” in Word. '
      + 'Third, write a Word notice for the session on August 12 at 9 AM in the training room on the second floor. Remind people to bring their badges. Save it as “Training Notice”. This one can go ahead without the roster.',
    files: ['registration.xlsx'], answers: [], mustAsk: false, tasks: 3,
  },
  b: {
    say: 'Create two office computers. These three jobs are independent. '
      + 'First, write a Word notice about the all-day warehouse stocktake on September 5. Shipping is suspended that day. Include a contact and extension. Ask me first for both details. Save it as “Stocktake”. '
      + 'Second, make an Excel expense report for a $553 train ticket, two nights at $420 each and three days of meals at $100 a day. Show each subtotal and the total. Save it as “Expenses”. '
      + 'Third, write a half-page Word guide for new hires. Pick up a badge at reception at 9 AM, collect a computer from IT at 10 AM and attend orientation in room 301 at 2 PM. Save it as “First Day”.',
    files: [], answers: [{ when: /contact|extension/i, say: 'Use Jamie Lee, extension 8021.' }], mustAsk: true, tasks: 3,
  },
  c: {
    say: 'Create two office computers. I need four files for a team outing. '
      + 'First, make an Excel budget for 24 people. We need two buses at $1,500 each, lunch at $60 per person and tickets at $85 per person. Show subtotals and the total. Save it as “Budget”. '
      + 'Second, use the finished budget to write a half-page funding request in Word with all subtotals and the total. Save it as “Funding Request”. '
      + 'Third, summarize that request in one paragraph of up to 100 characters, including the total. Save it as “Summary” in Word. '
      + 'Fourth, make an independent Excel itinerary. Meet at the office entrance at 8:00, reach the park at 9:30, have lunch at noon and head back at 15:00. Save it as “Itinerary”.',
    files: [], answers: [], mustAsk: false, tasks: 4,
  },
};
