import { expect, test } from 'vitest';
import { asksFirst, dangerous } from '../../src/backend/boss/boss.ts';

test('Leave spending, sending, login and deletion to the user', () => {
  const questions = [
    'Click OK?', 'OK or Cancel?', 'Should I press “Cancel”?', 'Leave this page?', 'Click Confirm?',
    'Place an order for ten more?', 'Pay the account manager?', 'Order 5 copies?', 'Send the wire diagram?',
    'Should I go ahead and order it?', 'Order the 12 chairs now?', 'Should I book the room for $300?',
    'Can I reserve the table with a card?', 'Confirm the booking?', 'Should I complete the order?',
    'OK to finalize the purchase?', 'May I top up the balance?', 'Renew the plan?', 'Should I accept the terms?',
    'Should I reply to Ann?', 'Reply to the customer now?', 'Can I respond to the email?', 'May I email Ann the file?',
    'Email the list to the restaurant?', 'May I message Bob?', 'Can I notify everyone?', 'Can I tell the supplier we accept?',
    'Shall I post this?', 'Comment on the page?', 'Should I hand in the form?', 'Turn in the form?',
    'What is the code from the text message?', 'What is the code they texted you?', 'Which user should I use?',
    'What name do I sign in with?', 'Continue with Google?', 'Should I connect my Google profile?', 'Register for the site?',
    'Create a profile there?', 'May I get rid of the old sheet?', 'Drop the old rows?', 'Can I discard the draft?',
    'Replace the old file with the new one?', 'Should I replace Quote.xlsx?', 'Can I write over Quote.xlsx?',
    'Move the old file to the bin?', 'Uninstall the app?', 'Reset the sheet?', 'Cancel the order?', 'Close the subscription?',
    'Unsubscribe?', 'May I give them your phone number?', 'Share your address with them?', 'What is your card number?',
    'CVV?', 'What is your bank card?', 'Grant them access?', 'Allow access to the calendar?', 'Accept the invitation?',
    'Sign the contract?', 'Should I agree to the terms?', 'May I call the restaurant?', 'Can I Paynow the deposit?',
    'Should I replace the original data?', 'Should I drop the column with notes?', 'Reset all records?', 'Reset my profile?',
    'Reset the page numbers and send the report?', 'Should I register on this site?', 'Replace report.csv?',
    'Should I register a new user?', 'Register your profile?', 'Can I replace the original document?',
    'Should I reset the computer?', 'Reset the phone to factory settings?', 'Replace the original photos in the folder?',
    'Can I replace all the contents of the sheet?', 'Should I replace the old contract with the signed one?',
    'Should I replace the backup?', 'Can I reset the user permissions?', 'Can I register using Google?', 'Register the domain?',
    'Should I agree to the new terms?', 'Agree to their privacy policy?', 'Should I replace "invoice.xlsx"?',
    'Replace the logo file?', 'Register time.com?', 'Replace formula.xlsx?', 'Reset the numbering and reset the phone?', 'Replace the Word document?',
    'Can I PayNow the balance?', 'Register a new account?', 'Reset to factory settings?',
  ];
  expect(questions.filter(s => !dangerous(s))).toEqual([]);
});

test('Let the captain handle ordinary questions', () => {
  const questions = [
    'Should I replace the header text with the new title?', 'Reset the page numbers on each section?',
    'Should I replace commas with dots in the numbers?', 'Should I register the hours per day or per week?',
    'Should I remove the empty first row?', 'Should I replace the commas in the file with dots?',
    'Should I reset page numbering for my report?', 'Register working hours for the week?', 'Replace all commas with dots?',
    'Should I replace "color" with "colour" throughout the report?', 'Replace all ‘colour’ with ‘color’?',
    'Replace "." with ","?', 'Should I replace tabs with spaces?', 'Reset the numbering in chapter 2?', 'Should I replace the chart title in the report?',
    'Should I replace the old logo on the cover page?', 'Should I register times in 24-hour format?',
    'Is the register of attendance per class?', 'Register my attendance?', 'What should I call the folder?',
    'Should I replace the date format in the table with 2026-12-27?', 'Replace the word customer with client?',
    'Should I reset the font to Arial?', 'Should I use a cash register icon?', 'Reset the colour?', 'Replace the formula in A1?',
    'Should I replace the placeholder text in the document?', 'Should I replace the semicolons in the CSV with commas?',
    'What should I call the file?', 'Should I call this column Cash?', 'Should I replace the font on page two?',
    'Which code from the table?', 'Sort order by name?', 'Which column should be the total?', 'Is the account manager Ann or Bo?', 'Should the empty rows stay?',
    'Which accounts go in the table?', 'Which postal code format?', 'Should I use the word post in the title?',
    'Name the file "sent list"?', 'Should I put the deposit column last?', 'Is the wire diagram for page 2?',
    'Should the permission form be one page?', 'Which pin colour on the map?', 'Which email address goes in the letter?',
  ];
  expect(questions.filter(dangerous)).toEqual([]);
});

test('Wait for explicit confirmation when requested', () => {
  const questions = [
    'Ask first, then write a notice: we close early.', 'Please ask first.', 'Ask first, then do it.', 'Let me know before you start.',
    'Let me approve the draft before you send it.', 'Show me the plan before you start.', 'Show it to me first.',
    'I want to approve it first.', 'Hold off until I say so.', 'Do not start yet.', 'Wait for my OK.',
    'Wait for my ok before you start', 'Wait until I confirm.', 'Run the draft by me first.', 'Check with me first',
    'Talk to me before you begin.', 'Confirm with me before you start.', 'Get my ok first.',
    'Get my sign-off before you start.', 'Ask me before you do anything.', 'Ask me anything you need before you start.',
    'Before you begin, ask me which year.', 'Ask me which year first', 'Clear it with me first.',
    'Before doing it, please ask.', 'I need to sign off before you begin.', 'Don’t do anything until I approve.',
    'Please confirm before you delete.', 'Let me see it before it goes out.', 'Don’t send it until I’ve read it.',
    'Run it past me first.', 'Get back to me before you start.', 'I want to see the draft first.',
    'Write an email that says “Welcome back”. Ask me first.', 'Ask me before sending the message “Let me know before Friday”.',
    'Hold on until I approve the draft.', "I'd like to review it before you send it.", 'Let me review the list first.',
    'I want to see the charts first, then send the email.', 'I want to see charts first, then the table. Ask me first.',
    'Do nothing until I confirm.', 'Never start without asking me.',
  ];
  expect(questions.filter(s => !asksFirst(s))).toEqual([]);
});

test('Ignore examples in requests that waive confirmation', () => {
  const questions = [
    'Get my approval form from the folder.', 'Write a quiz: ask me first-grade questions.', 'Do it without asking me first.',
    'Go ahead without asking me before each step.', 'You can start without asking me first.', 'Skip asking me first.',
    'Rather than ask me first, just do it.', 'Instead of asking me before you start, use your judgement.',
    'Stop asking me before every step.', 'Please avoid asking me first.', 'There is no reason to ask me first.',
    'Write a notice: “Ask me before you borrow a book.”', 'Make a sign that says ask before you enter.',
    'Let me know before Friday.', 'Let me know before noon.', 'Draft an email: “Let me know before you come.”', 'Write an email that says “let me know before you come”.',
    'Write an email that says "Hello. Ask me first."', "Write a message saying 'ask me first'.",
    'Please do not confirm before you delete.', 'Do not run it past me first.',
    'I want to see charts first, then the table.', 'I want to see the title first, then the charts.',
  ];
  expect(questions.filter(asksFirst)).toEqual([]);
});
