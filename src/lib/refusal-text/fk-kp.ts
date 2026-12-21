import type { RefusalEntries } from "./types";

/** MLFK to MLKP: pause switches, final pay, holidays, offices, imports, billing, invoices, incidents, jobs, simple projects, KPIs. */
export const FK_KP: RefusalEntries = {
  MLFK1: [
    "Metalira support has paused this feature for your company.",
    "Metalira support.",
    "Contact Metalira support to ask when it will be back.",
  ],
  MLFX1: ["A later run has to be reversed first.", "", "Reverse the later run, then this one."],
  MLFX2: [
    "Pay rates are kept as dated versions and can't be removed.",
    "",
    "Add a new version instead.",
  ],
  MLFZ1: [
    "This worker already has this kind of final-pay item on another run.",
    "",
    "If this is a further item and not the same one again, say why.",
  ],
  MLFZ2: [
    "Only an owner or HR can change the declared rent.",
    "An owner or HR.",
    "Ask one of them to change it.",
  ],
  MLGS1: [
    "Google sign-in can only be turned back on after a fresh password sign-in.",
    "",
    "Sign in with your password again, then turn Google back on.",
  ],
  MLGS2: [
    "This Google account doesn't match the sign-in address.",
    "",
    "Use the Google account with the same email address as your login.",
  ],
  MLHC1: [
    "A headcount row can't move to another contract, or this contract is no longer a draft.",
    "",
    "Add the headcount to the right draft contract.",
  ],
  MLHC2: [
    "A site still has headcount on this contract.",
    "",
    "Remove the headcount at that site first.",
  ],
  MLHD1: ["That day is already a holiday.", "", "Nothing more to do."],
  MLHD2: ["A holiday is never deleted or changed.", "", "Remove it and add the right one."],
  MLHO1: [
    "A client's site can't become an office, or an office a client's site.",
    "",
    "Add a new site of the right kind instead.",
  ],
  MLHO2: [
    "An office isn't a client's site, so it can't be on a contract.",
    "",
    "Choose a client's site.",
  ],
  MLHO3: ["An office has no headcount to bill.", "", "Choose a client's site for headcount."],
  MLHO4: [
    "An office isn't a client's site, so its posts have no contract.",
    "",
    "Add the post at a client's site, or use an office post.",
  ],
  MLHO5: [
    "An office has no client or projects.",
    "",
    "Map the person to the office alone, and take them off their projects first.",
  ],
  MLHO6: [
    "This person is mapped to an office and can't take a client's shift.",
    "",
    "Map them to the client's site first.",
  ],
  MLHO7: [
    "That employee isn't mapped to an office from that day.",
    "",
    "Map them to the office first.",
  ],
  MLHO8: [
    "A post at a client's site belongs to its contract.",
    "",
    "Choose the post's own contract.",
  ],
  MLIB1: [
    "Inbox items are never deleted or changed, and each is emailed once.",
    "",
    "Nothing more to do.",
  ],
  MLIM1: [
    "Some of these rows were imported a moment ago, or some still need fixing.",
    "",
    "Check the file again.",
  ],
  MLIM2: [
    "This import can't be changed: its upload was removed, it was cancelled, or it has employees in it already.",
    "",
    "Upload the file again if you still need it.",
  ],
  MLIM3: ["That row is already imported.", "", "Leave it out and import the rest."],
  MLIM4: ["Some rows of this file weren't saved.", "", "Check the file again."],
  MLIN1: [
    "Incidents, notes and incident kinds are never edited or deleted, and a new VAT rate starts tomorrow or later.",
    "",
    "Add a note, a correction or a new version instead, or close an incident with a reason.",
  ],
  MLIN2: [
    "A VAT version in force or past is kept as it was, and billing records are kept.",
    "",
    "Add a new VAT version from tomorrow instead.",
  ],
  MLIN3: [
    "That site isn't one you can use for an incident, or a billing number can't change that way: numbers are given only when a document is posted and the first number can't change once numbering has started.",
    "",
    "Choose an active site you look after, or leave the numbering as it is.",
  ],
  MLIN4: [
    "That kind or VAT setting isn't valid: choose a kind from the list (a company keeps 1 to 30 active kinds), or standard, exempt or zero-rated VAT with a reference or reason of 3 to 200 characters, with no web addresses or bank details.",
    "",
    "Correct the choice and save again.",
  ],
  MLIN5: [
    "A limit or a one-time record was reached: the accountant's confirmation is recorded once and billing settings are kept, or you have reached the day's limit of incident reports.",
    "",
    "Reload the page. If you reached the day's limit of incident reports, try again tomorrow.",
  ],
  MLIN6: [
    "The text or choice isn't allowed: reminder settings take on or off and low, medium or high, and an incident's text must be in plain words.",
    "",
    "Correct the choice, and use plain words with no phone, account or ID numbers.",
  ],
  MLIN7: [
    "The invoice draft isn't valid: it needs 1 to 500 lines that match the contract, its rate card and the approved work, with figures that add up. For an incident, the note doesn't fit its state.",
    "",
    "Refresh the draft and try again, or check the incident's state and add the note again.",
  ],
  MLIN8: [
    "Something on the draft or incident isn't there any more: the work, cost or milestone isn't waiting on this contract in the period or is already on another invoice, or the photo doesn't fit or wasn't uploaded.",
    "",
    "Refresh the queue and try again, or add the photo again (an incident has at most 4).",
  ],
  MLIN9: [
    "The draft or the time isn't valid: the VAT, the client's tax settings or something the draft was made from changed since you opened it, or an incident's time is outside the days allowed.",
    "",
    "Refresh the draft and try again, or choose a time in the days allowed.",
  ],
  MLINA: [
    "The issue date isn't allowed: it must be today or up to 7 days back, not before the period ends, and not before the latest posted invoice's. For an incident photo, the photo notice must be agreed first.",
    "",
    "Choose a valid issue date, or agree to the photo notice.",
  ],
  MLINB: [
    "This job or day is on an invoice.",
    "A manager can credit the invoice line.",
    "Credit the invoice line first.",
  ],
  MLINC: [
    "Every invoice prints your company's TIN, and it isn't set.",
    "An owner, a super admin or Finance.",
    "Add your company's TIN in Settings, Company first.",
  ],
  MLIND: ["This client has no billing contact.", "", "Add a billing contact for the client first."],
  MLINE: [
    "Your company has no bank account in force on that day.",
    "An owner, a super admin or Finance.",
    "Add the account in Settings first.",
  ],
  MLINF: [
    "An invoice is never deleted or changed once posted.",
    "",
    "Discard a draft, or credit a posted invoice.",
  ],
  MLING: [
    "A draft for this contract and period already exists.",
    "",
    "Open the draft and refresh it.",
  ],
  MLINH: [
    "The invoice text isn't allowed.",
    "",
    "Use plain words without an account number or personal numbers.",
  ],
  MLINI: ["Invoice documents and sends are kept as written.", "", "Nothing more to do."],
  MLINJ: [
    "A PDF is made once the invoice is posted, and an invoice is sent once it is posted.",
    "",
    "Post the invoice first.",
  ],
  MLINK: ["The PDF isn't made yet.", "", "Try again in a minute."],
  MLINL: ["That document or send doesn't match its invoice.", "", "Reload the page and try again."],
  MLINM: [
    "Send only to the client's own contacts, 1 to 10 of them, once each.",
    "",
    "Choose the contacts again.",
  ],
  MLINN: ["This send is already finished.", "", "Reload the page."],
  MLINO: [
    "Your company bank account changed after this issue date.",
    "",
    "Use today's date, or the date the new account started or later, so the invoice shows the account in use.",
  ],
  MLINP: [
    "An office's incidents are never shared with a client.",
    "",
    "Share only incidents from a client's site.",
  ],
  MLINQ: [
    "This kind is on incidents already, so its name stays.",
    "",
    "Archive it and add a new kind.",
  ],
  MLJB1: ["Jobs are recorded on per-job contracts only.", "", "Choose a per-job contract."],
  MLJB2: ["This contract isn't live yet.", "", "Record jobs once the contract is live."],
  MLJB3: [
    "Choose the day the job was done: today or earlier, inside the contract's dates.",
    "",
    "Correct the date and save again.",
  ],
  MLJB4: [
    "A job's site is one of its contract's sites.",
    "",
    "Choose one of this contract's sites.",
  ],
  MLJB5: [
    "The rate card in force on that day has no job rate for it.",
    "",
    "Add the rate to the rate card first.",
  ],
  MLJB6: [
    "Enter how many: a whole number from 1 to 10,000.",
    "",
    "Correct the number and save again.",
  ],
  MLJB7: [
    "The job text isn't allowed.",
    "",
    "Use plain words without an account number or personal numbers.",
  ],
  MLJB8: ["That person wasn't found.", "", "Choose the person from the list again."],
  MLJB9: [
    "This job is already cancelled, or it is on an invoice.",
    "",
    "Credit the invoice line first if it is invoiced.",
  ],
  MLJS0: [
    "Project tools, stage completion and stage amounts are changed on screen, not through Lira.",
    "",
    "Open the project page or Settings, Company.",
  ],
  MLJS1: [
    "This is part of Advanced project tools.",
    "An owner or a super admin can turn them on in Settings, Company.",
    "Ask one of them, or use the Simple tools.",
  ],
  MLJS2: ["Your company uses Advanced project tools.", "", "Ask for a stage check instead."],
  MLJS3: [
    "This stage is done already, or a stage check from Advanced project tools waits on it.",
    "",
    "Turn Advanced on in Settings, Company, to decide the check.",
  ],
  MLJS4: [
    "Only the project's manager, an owner, a super admin or an operations manager marks a stage done.",
    "The project's manager, an owner, a super admin or an operations manager.",
    "Ask one of them to mark it done.",
  ],
  MLKP1: [
    "KPI readings and the risks and issues log are never edited or deleted, and a KPI is never deleted.",
    "",
    "Add a correcting reading, or retire the KPI.",
  ],
  MLKP2: ["A KPI's unit and direction are fixed.", "", "Add a new KPI instead."],
  MLKP3: [
    "This project is cancelled, so its KPIs, readings and risks are locked.",
    "An owner, admin, operations manager or someone with the Projects role can reopen it.",
    "Reopen the project to change them.",
  ],
  MLKP4: [
    "The amber threshold isn't on the right side of the target. Where higher is better it is below, and where lower is better it is above.",
    "",
    "Correct the threshold and save again.",
  ],
  MLKP5: [
    "This KPI is retired and takes no more readings.",
    "",
    "Add a new KPI if you need to keep measuring.",
  ],
  MLKP6: ["This KPI changed since you opened it.", "", "Refresh the page and try again."],
  MLKP7: [
    "A risk takes a likelihood and an impact, and an issue takes a severity, each low, medium or high.",
    "",
    "Choose them and save again.",
  ],
  MLKP8: [
    "The owner must be the project's manager or a manager on it.",
    "",
    "Choose someone on the project.",
  ],
  MLKP9: [
    "A limit is reached: 30 KPIs in use, 2,000 readings a KPI, or 200 risks and issues.",
    "",
    "Retire or close some first.",
  ],
  MLKPA: [
    "Choose one of this KPI's readings to correct, one that wasn't corrected already.",
    "",
    "Reload the page and choose again.",
  ],
  MLKPB: ["Nothing changed.", "", "Change something, then save."],
  MLKPC: ["A KPI isn't an amount.", "", "Track money on the project's budget."],
  MLKPD: ["A reading is dated today or earlier.", "", "Choose today or an earlier date."],
  MLKPE: ["This project has a KPI of that name already.", "", "Choose a different name."],
  MLKPF: [
    "A correction keeps the date and target of the reading it corrects.",
    "",
    "Keep them as they are.",
  ],
  MLKPG: ["The owner must be a member of this company.", "", "Choose someone in the company."],
};
