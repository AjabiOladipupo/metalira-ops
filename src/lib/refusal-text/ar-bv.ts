import type { RefusalEntries } from "./types";

/** MLAR to MLBV: bank files, assignments, bank-detail changes, statements, bulk people, verification. */
export const AR_BV: RefusalEntries = {
  MLAL0: ["Phone alerts are set on screen, not through Lira.", "", "Do it on screen."],
  MLAL1: [
    "This browser can't show alerts from Metalira Ops.",
    "",
    "Try Chrome, Edge, Firefox or Safari. On an iPhone, open the app from your home screen.",
  ],
  MLAL2: [
    "Choose a start time, an end time and at least 1 day.",
    "",
    "Check the hours, then save again.",
  ],
  MLAL3: ["Only managers send urgent messages.", "A manager.", "Send it as an ordinary message."],
  MLAL4: [
    "You can send 3 urgent messages an hour and 10 a day.",
    "",
    "Delete it and send it again without Urgent.",
  ],
  MLAL5: ["You can change your alerts 20 times an hour.", "", "Wait an hour, then try again."],
  MLAR1: [
    "This part of the app is hidden for your role or switched off for your company.",
    "",
    "An owner can show a hidden part in Settings, Team, or an owner or an admin can switch a part on in Settings, App and features. If Metalira turned it off, contact Metalira support.",
  ],
  MLAR2: [
    "Either a supplementary bank file is kept exactly as it was made and is only made for a released run, or no one else can approve this run because the Finance members who could approve it have Payroll hidden.",
    "",
    "For a supplementary file, make a new one for the released run instead of changing it. For an approval, ask an owner to show Payroll on a Finance role in Settings, Team.",
  ],
  MLAR3: [
    "Nobody left out of this run's bank file has bank details in force yet, so there is nothing to pay.",
    "HR adds the details and a second person approves them.",
    "Add the bank details, then make the supplementary file again.",
  ],
  MLAR4: [
    "The supplementary file didn't match the workers still to pay and their bank details in force now.",
    "",
    "Reload the page and make the file again.",
  ],
  MLAR5: [
    "This run already has a supplementary file waiting.",
    "",
    "Say why it is being replaced, then make the new one.",
  ],
  MLAR6: [
    "The current supplementary file was downloaded, and replacing it could mean two files get paid.",
    "",
    "Confirm it wasn't uploaded to the bank before you replace it.",
  ],
  MLAR7: [
    "The supplementary file changed since you looked.",
    "",
    "Reload the page, check the control totals and confirm again.",
  ],
  MLAR8: [
    "You made this supplementary file, so you can't confirm it went to the bank.",
    "An owner, a super admin or someone in Finance who didn't make it.",
    "Ask them to confirm it.",
  ],
  MLAR9: [
    "You prepared or changed this run, so you can't confirm its supplementary file.",
    "An owner, a super admin or someone in Finance who didn't prepare the run, or enter its workers' rent or tax records.",
    "Ask them to confirm it.",
  ],
  MLARA: [
    "Nobody has downloaded this supplementary file yet.",
    "",
    "Download it, upload it to your bank, then confirm.",
  ],
  MLARB: [
    "This file is already paid. Uploading it again would pay people twice.",
    "",
    "Say why you need the file again, and never upload it to the bank a second time.",
  ],
  MLARC: [
    "Only a payment recorded against a cancelled remittance can be refunded or offset.",
    "",
    "Check the remittance the payment belongs to.",
  ],
  MLARD: [
    "That is more than the payment still has left to settle.",
    "",
    "Enter an amount up to what is still to resolve.",
  ],
  MLARE: [
    "An offset goes against a later remittance to the same authority that still stands.",
    "",
    "Choose a later remittance to that authority.",
  ],
  MLARF: [
    "That is more than the later remittance still owes.",
    "",
    "Enter an amount up to what that remittance still owes.",
  ],
  MLARG: [
    "The receipt isn't one of this remittance's.",
    "",
    "Upload the refund's receipt again, then record it.",
  ],
  MLARI: [
    "Refunds and offsets are kept as written and can't be changed.",
    "",
    "Record a new one if something was wrong.",
  ],
  MLAS1: [
    "That site or project belongs to another client.",
    "",
    "Choose a site or project of the same client.",
  ],
  MLAS2: ["This employee has left, so their mapping can't change.", "", "Nothing more to do here."],
  MLAS3: [
    "This assignment is already in force and can't be removed.",
    "",
    "Close it instead, from tomorrow.",
  ],
  MLAS4: ["That site wasn't found.", "", "Pick the site from the list again."],
  MLAS5: ["That project wasn't found.", "", "Pick the project from the list again."],
  MLAS6: [
    "That site is archived.",
    "An owner, admin or operations manager can restore it.",
    "Restore the site before you assign people to it.",
  ],
  MLAS7: [
    "That client is archived.",
    "An owner, admin or operations manager can restore it.",
    "Restore the client before you assign people to it.",
  ],
  MLBF1: [
    "A worker's account number on file doesn't match its last four digits, can't be read, or isn't 10 digits.",
    "HR.",
    "Check and enter the account number again on the person's page, then make the file again.",
  ],
  MLBF2: [
    "Someone in this run has no bank details, and HR didn't mark that as checked on this run.",
    "HR adds the details and a second person approves them.",
    "Add the bank details, then make the bank file again.",
  ],
  MLBF3: [
    "Someone in this run has no bank code.",
    "HR can fix their bank details.",
    "Check the bank details on their page, then make the bank file again.",
  ],
  MLBF4: [
    "The bank file doesn't match the run's payslips and the bank details in force now.",
    "",
    "Reload the page and make the file again.",
  ],
  MLBF5: [
    "A bank file is kept as it was made, and it is made only for an approved run that isn't released yet.",
    "",
    "Make a new file instead of changing this one.",
  ],
  MLBF6: [
    "This run already has a bank file.",
    "",
    "Say why it is being replaced, then make the new one.",
  ],
  MLBF7: [
    "The run can't be released before its bank file is made and uploaded to the bank.",
    "A person with Payroll access can make the file.",
    "Make the bank file, upload it to your bank, then release.",
  ],
  MLBF8: [
    "You prepared or changed this run, so you can't release it.",
    "An owner, a super admin or someone in Finance who didn't prepare it, or enter its workers' rent or tax records.",
    "Ask them to release it.",
  ],
  MLBF9: ["The bank file wasn't stored.", "", "Try again. If it keeps failing, contact support."],
  MLBFA: [
    "You made this bank file, so you can't confirm it went to the bank.",
    "An owner, a super admin or someone in Finance who didn't make it.",
    "Ask them to confirm it.",
  ],
  MLBFB: [
    "The current bank file was downloaded, and replacing it could mean two files get paid.",
    "",
    "Confirm it wasn't uploaded to the bank before you replace it.",
  ],
  MLBFC: [
    "The bank file changed since you looked.",
    "",
    "Reload the page, check the control totals and confirm again.",
  ],
  MLBFD: [
    "Nobody has downloaded this bank file yet.",
    "",
    "Download it and upload it to your bank first, then confirm.",
  ],
  MLBFE: [
    "This file is already paid. Uploading it again would pay people twice.",
    "",
    "Say why you need the file again, and never upload it to the bank a second time.",
  ],
  MLBG1: [
    "Budget lines are never edited or deleted.",
    "",
    "Change or remove a line by saving a new version.",
  ],
  MLBG2: [
    "This project is cancelled, so its budget is locked.",
    "An owner, admin, operations manager or someone with the Projects role can reopen it.",
    "Reopen the project to change its budget.",
  ],
  MLBG3: [
    "The budget line needs a valid type and category.",
    "",
    "Choose labour, materials or an active cost category. A cost line needs a category; labour and materials take none.",
  ],
  MLBG4: [
    "That phase isn't one of this project's.",
    "",
    "Choose one of this project's phases, or none.",
  ],
  MLBG5: [
    "That budget line wasn't found, was removed, or changed since you opened it.",
    "",
    "Refresh the page and try again, or add a new line.",
  ],
  MLBG6: [
    "A budget amount must be above ₦0 and at most ₦10,000,000,000.",
    "",
    "Enter an amount in that range.",
  ],
  MLBG7: [
    "Nothing changed in this budget line.",
    "",
    "Change the amount, the category, the phase or the description, then save.",
  ],
  MLBG8: [
    "A project has at most 200 budget lines.",
    "",
    "Remove a line you no longer need, then add this one.",
  ],
  MLBG9: [
    "A reason is needed for this budget change.",
    "",
    "Say why the line changes, is removed or is rejected.",
  ],
  MLBGB: [
    "Nobody approves a budget line they entered.",
    "An owner, super admin, Finance, an operations manager or someone with the Projects role, other than the person who entered it.",
    "Ask one of them to approve it.",
  ],
  MLBGC: [
    "A newer version of this line was entered since.",
    "",
    "Refresh the page and decide the newer version.",
  ],
  MLBGD: ["This version was decided already.", "", "Refresh the page to see the decision."],
  MLBK1: [
    "You raised this request, so you can't approve or reject it.",
    "An owner, a super admin, HR or someone in Finance other than you.",
    "Ask one of them to decide it.",
  ],
  MLBK2: [
    "These are your own bank details, so someone else must decide.",
    "An owner, a super admin, HR or Finance, other than you.",
    "Ask one of them to decide it.",
  ],
  MLBK3: [
    "This change is on hold for 72 hours after approval, or it has already taken effect.",
    "",
    "Wait for the hold to end, or raise a new change if it has taken effect.",
  ],
  MLBK4: [
    "Bank-detail requests are kept as history. This one is already decided and can't be changed or deleted.",
    "",
    "Raise a new request if the details are still wrong.",
  ],
  MLBK5: [
    "This employee has left, so their bank details can't change.",
    "",
    "Nothing more to do here.",
  ],
  MLBK6: [
    "Bank details for a new employee need a second person to approve them.",
    "An owner, a super admin, HR or Finance can raise and approve the change.",
    "Add the employee, then raise a bank-detail change.",
  ],
  MLBK7: [
    "You have asked to change your bank details 3 times in the last 24 hours.",
    "",
    "Try again tomorrow, or ask HR for help.",
  ],
  MLBKC: ["The bank code doesn't match the bank chosen.", "", "Pick the bank from the list again."],
  MLBL1: ["Too many bank account checks in the last hour.", "", "Try again later."],
  MLBL2: [
    "Your company has used up its bank account checks for now.",
    "",
    "Try again later, or tomorrow if you hit the daily limit.",
  ],
  MLBL3: ["That bank check wasn't found.", "", "Check the account again."],
  MLBL4: ["That bank check is more than 30 minutes old.", "", "Check the account again."],
  MLBL5: ["That bank check has already been used.", "", "Check the account again."],
  MLBL6: ["The bank or account number changed after the check.", "", "Check the account again."],
  MLBL7: [
    "The account name must be checked with the bank before the request is sent.",
    "",
    "Check the account name, then send the request.",
  ],
  MLBL8: [
    "A bank request can't be edited once it is raised.",
    "",
    "Reject it and raise a new one.",
  ],
  MLBL9: ["Bank account checks are busy right now.", "", "Try again in a few minutes."],
  MLBLC: [
    "This account wasn't checked with the bank, so you need to say how you confirmed it.",
    "",
    "Say how you confirmed it in at least 10 characters, for example from the employee's bank letter.",
  ],
  MLBLT: [
    "A test lookup can't be used for real bank details.",
    "",
    "Check the account with a live bank lookup.",
  ],
  MLBM1: ["Choose Replace or Add, and a site.", "", "Pick both, then try again."],
  MLBM2: [
    "Nobody was mapped: none of the people selected can be mapped here.",
    "",
    "Check that they are employed and the site is active, then try again.",
  ],
  MLBM3: [
    "That site or project wasn't found, or doesn't belong to this client.",
    "",
    "Choose a site and up to 50 projects of the same client.",
  ],
  MLBMP: ["This is a preview. Nothing was saved yet.", "", "Check the preview, then confirm."],
  MLBS1: [
    "That isn't one of the company's bank accounts in use or retired.",
    "",
    "Choose one of the company's accounts.",
  ],
  MLBS2: [
    "This statement is for another account.",
    "",
    "Choose the account it belongs to, or choose the right file.",
  ],
  MLBS3: [
    "The statement didn't arrive, or doesn't match the file chosen.",
    "",
    "Choose the file again.",
  ],
  MLBS4: [
    "This file was already imported, so nothing was added.",
    "",
    "Choose a different statement or a different period.",
  ],
  MLBS5: [
    "The file has no statement lines, or more than 20,000.",
    "",
    "Check the file, or export a shorter period.",
  ],
  MLBS6: [
    "A line in the statement isn't valid, such as a date that isn't a real day.",
    "",
    "Fix the file, or export the statement again from your bank.",
  ],
  MLBS7: [
    "Statement formats, imports and lines are kept as written.",
    "",
    "Import the statement again if something was wrong.",
  ],
  MLBS8: [
    "That line isn't waiting for this any more, or can't change that way.",
    "",
    "Reload the page.",
  ],
  MLBS9: [
    "A reason is needed.",
    "",
    "Say why, in up to 500 characters, without an account number.",
  ],
  MLBU1: [
    "Select at least one employee, and no more than the limit at a time.",
    "",
    "Change your selection and try again.",
  ],
  MLBU2: [
    "Nothing was changed: none of the people selected can be changed this way.",
    "",
    "Check the reasons shown in the preview and select again.",
  ],
  MLBU3: [
    "The reason is missing or not allowed.",
    "",
    "Give a reason in plain text up to 500 characters, without web addresses or personal numbers.",
  ],
  MLBU4: ["A last working day is needed.", "", "Choose the last working day."],
  MLBU5: [
    "Choose one line manager who is a manager in this company and still here.",
    "",
    "Pick a line manager who isn't on the worker list.",
  ],
  MLBU6: [
    "The list changed since the preview, or the preview is too old.",
    "",
    "Preview again, then confirm.",
  ],
  MLBV1: [
    "A bank verification record is kept as written.",
    "",
    "Send a new verification if something was wrong.",
  ],
  MLBV2: [
    "This account already has a verification waiting or done.",
    "",
    "Wait for the decision, or check the account's status.",
  ],
  MLBV3: [
    "The name on the documents must be the same as the account name.",
    "",
    "Check the documents and the account name, then try again.",
  ],
  MLBV4: [
    "Someone other than the person who sent the documents must decide.",
    "An owner, a super admin, an operations manager or Finance, other than the sender.",
    "Ask one of them to decide.",
  ],
  MLBV5: [
    "Bank account verification is done on screen, not through Lira.",
    "",
    "Open Settings, Bank account verification.",
  ],
  MLBV6: [
    "This verification isn't waiting for a decision.",
    "",
    "Reload the page to see where it stands.",
  ],
  MLBV7: [
    "The names are close but not the same, or a reason is missing.",
    "",
    "Say in at least 10 characters why the documents and the account belong to the same business, or say why it is rejected so it can be put right.",
  ],
  MLBV8: [
    "Only an approved account, or the one in use, can be verified.",
    "",
    "Reject this account, or get it approved first.",
  ],
  MLBV9: ["Too many verifications or documents today.", "", "Try again tomorrow."],
  MLBVA: [
    "You can't confirm this alone right now.",
    "An owner, a super admin, an operations manager or Finance, other than you.",
    "Ask another approver to confirm it.",
  ],
  MLBVB: ["Your password is needed to confirm it's you.", "", "Enter your password again."],
  MLBVC: [
    "The documents aren't right.",
    "",
    "Upload 1 to 5 documents as PDF, PNG or JPEG, or choose them again.",
  ],
};
