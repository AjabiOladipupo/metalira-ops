/**
 * Copy for the worker app (/m). English only for now (owner decision 16): every worker-facing
 * sentence lives here so other languages can be added later without touching the screens.
 * Sentence case, plain words a site worker reads easily, no emoji or exclamation marks.
 */
import { APP_NOTICE } from "./consent";
import { plainSay, type Say } from "@/lib/words";

/**
 * The copy in the company's own words (slice 12.5). The checkpoint and incident screens work with
 * no network from a shell that knows no company, so their sentences keep the app's words, as do
 * the notices.
 */
export const workerMessagesIn = (say: Say) =>
  ({
    /** Between two facts on one line: "Security guard · MO-0114". */
    separator: " · ",
    /** Parent page names for back arrows, read as "Back to <name>". */
    back: {
      home: "home",
      me: "Me",
      inbox: "Inbox",
      workersPage: "Metalira Ops for workers",
    },
    signIn: {
      title: "Sign in",
      intro: "Use the company code and staff ID on your invite, and your PIN.",
      companyCode: "Company code",
      companyCodePlaceholder: "For example K7PQ2M",
      staffId: "Staff ID",
      staffIdPlaceholder: "For example MO-0114",
      pin: "PIN",
      pinHint: "6 digits.",
      submit: "Sign in",
      pending: "Signing in…",
      forgot: "Forgot your PIN? Ask HR or your supervisor for a new invite.",
      pinSet: "Your PIN is set. Sign in with it now.",
      /** Wrong PIN, or an unknown company code or staff ID: never say which. */
      invalid: "Those details don't match. Check the company code, staff ID and PIN.",
      locked:
        "Too many wrong tries. Sign-in is locked for 15 minutes. Your manager or HR can unlock it sooner, or send a new invite if you've forgotten your PIN.",
      /** The 3rd lockout in 24 hours (owner decision 18). */
      held: "Sign-in is locked after too many wrong tries today. Ask HR for a new invite to set a new PIN.",
      ipBlocked: "Too many tries from this network. Wait 15 minutes and try again.",
      /** The company cap on wrong PINs (owner decision 18). */
      companyThrottled:
        "Too many wrong PINs at your company in the last few minutes. Wait 15 minutes and try again.",
      unavailable: "Sign-in isn't working right now. Try again in a minute.",
      notConfigured: "Phone sign-in is not set up on this deployment yet.",
    },
    invite: {
      eyebrow: "Invite",
      title: "Set your PIN",
      /** Shown as "Is this you? Musa Ibrahim · staff ID MO-0114"; the staff ID never wraps. */
      confirmName: (name: string) => `Is this you? ${name}`,
      confirmStaffId: (staffId: string) => `staff ID ${staffId}`,
      company: (company: string) =>
        `${company} uses Metalira Ops for clock-in, leave and payslips.`,
      notYou: "Not you? Don't continue. Tell HR the invite went to the wrong person.",
      pin: "New PIN",
      pinHint: "6 digits you will remember. Not 111111 or 123456.",
      pinConfirm: "Type the PIN again",
      pinMismatch: "The two PINs don't match.",
      noticeTitle: APP_NOTICE.title,
      /** The worker app notice (src/lib/messages/consent.ts APP_NOTICE), as one paragraph. */
      notice: APP_NOTICE.body.join(" "),
      noticeAgree: "I have read this and I am the person named above.",
      noticeRequired: "Tick the box to continue.",
      submit: "Set PIN and sign in",
      pending: "Saving…",
      keep: (companyCode: string, staffId: string) =>
        `Keep these for signing in: company code ${companyCode}, staff ID ${staffId}.`,
      invalid: "This invite link is not valid. Ask HR for a new one.",
      used: "This invite has already been used. Sign in with your PIN, or ask HR for a new invite.",
      revoked: "This invite was replaced by a newer one. Use the latest invite from HR.",
      expired: "This invite has expired. Invites last 7 days. Ask HR for a new one.",
      ended: "This invite is no longer valid.",
      failed: "Your PIN was not saved. Try again in a minute.",
      goToSignIn: "Go to sign in",
    },
    nav: {
      label: "Worker menu",
      home: "Home",
      clock: "Clock",
      leave: "Leave",
      payslips: "Payslips",
      me: "Me",
    },
    /** Offline banner, offline page, install card and update prompt (slice 3.4). */
    offline: {
      /** The black banner, per the WkHome and WkClock boards. */
      banner: "No network. Saved on phone, will send when network returns.",
      saved: (count: number) =>
        count === 1
          ? "1 clock-in or clock-out saved on phone"
          : `${count} clock-ins and clock-outs saved on phone`,
      sending: (count: number) =>
        count === 1
          ? "Sending 1 clock-in or clock-out saved on phone."
          : `Sending ${count} clock-ins and clock-outs saved on phone.`,
      storageLow:
        "Phone storage is nearly full. Free up some space so new clock-ins can be saved on the phone.",
      pageTitle: "No network",
      pageBody:
        "This screen needs the internet. Anything you saved on the phone stays here and sends when the network returns.",
      retry: "Try again",
      home: "Go to home",
      updateReady: "New version ready.",
      updateReload: "Tap to reload",
      installTitle: "Add to home screen",
      installBody: "Open Metalira Ops like any other app, even with weak network.",
      installButton: "Add to home screen",
      installIos: "In Safari, tap Share, then Add to Home Screen.",
      installDismiss: "Not now",
      signOutTitle: (punches: number, messages: number) => {
        const parts = [
          punches > 0
            ? `${punches} ${punches === 1 ? "clock-in or clock-out" : "clock-ins and clock-outs"}`
            : null,
          messages > 0 ? `${messages} chat ${messages === 1 ? "message" : "messages"}` : null,
        ].filter(Boolean);
        return `${parts.join(" and ")} ${punches + messages === 1 ? "is" : "are"} not sent yet`;
      },
      signOutMessages:
        "If you sign out now they will be deleted. Stay signed in until you have network, then try again.",
      signOutBody:
        "They are saved only on this phone. If you sign out now they will be deleted and your company will not get them. Stay signed in until you have network, then try again.",
      signOutStay: "Stay signed in",
      signOutAnyway: "Sign out and delete them",
      signOutOffline:
        "You have no network, so you can't sign out right now. Try again when you have network.",
    },
    home: {
      hello: (firstName: string) => `Hello, ${firstName}`,
      myProfile: "My profile",
      shiftLabel: "Your shift today",
      noShift: "No shift today",
      noShiftHint: "Your shifts show here once your company publishes a rota.",
      shortcuts: "Shortcuts",
      tiles: {
        shifts: "My shifts",
        leave: "Leave",
        payslips: "Payslips",
        incident: "Report incident",
        help: "Help",
      },
      location: "Your location is used only while you are clocked in.",
      signOut: "Sign out",
      unlinkedTitle: "Almost there",
      unlinked: say(
        "Your login isn't linked to your {staff|adj} record yet. Ask HR to send you an invite, then open it on this phone.",
      ),
    },
    /** Clock and My shifts when the company has Shifts switched off (slice 3.0). */
    shiftsOff:
      "Your company doesn't use clock-in or shifts in this app. Ask your supervisor or HR how your hours are recorded.",
    /** Clock, My shifts and My hours for someone who doesn't clock in (slice 12.9). */
    attendanceOff:
      "You don't need to clock in. Your company has switched clocking in off for you, so you have no shifts or hours here. Your leave and payslips are as usual.",
    /** Screens whose feature arrives in a later phase. */
    soon: {
      clock: {
        title: "Clock",
        body: "Clock-in opens once your company publishes rotas. Your location is used only while you are clocked in.",
      },
      shifts: {
        title: "My shifts",
        body: "Your shifts show here once your company publishes a rota.",
      },
      leave: {
        title: "Leave",
        body: "Leave requests open soon. Until then, ask your supervisor or HR.",
      },
      payslips: {
        title: "Payslips",
        body: "Your payslips show here after your company runs payroll in Metalira Ops.",
      },
      help: {
        title: "Help",
        body: "For help with this app, your shifts or your pay, ask your supervisor or HR. If you forget your PIN, HR can send you a new invite.",
      },
    },
    /** My shifts and the home card (slice 3.3): published shifts only. */
    shifts: {
      title: "My shifts",
      upcoming: "Next 14 days",
      earlier: "Last 7 days",
      today: "Today",
      tomorrow: "Tomorrow",
      empty:
        "No shifts in the next 14 days. Your shifts show here once your company publishes a rota.",
      earlierEmpty: "No shifts in the last 7 days.",
      /** "Gate A · Day at Apapa Warehouse 3". */
      where: (post: string, site: string) => `${post} at ${site}`,
      /** The home card's second line. */
      homeWhere: (post: string, site: string) => `${post} · ${site}`,
      alsoToday: (n: number) => `And ${n} more today`,
      allShifts: "All my shifts",
    },
    me: {
      title: "Me",
      tabs: "Me sections",
      profileTab: "Profile",
      queriesTab: "Queries",
      queriesEmpty: "No queries. When your line manager sends you a query, it shows here.",
      /** "Security guard · MO-0114", or "Staff ID MO-0114" with no job title; the ID never wraps. */
      staffIdOnly: (staffId: string) => `Staff ID ${staffId}`,
      notSet: "Not set",
      work: "Work",
      department: "Department",
      lineManager: "Line manager",
      lineManagerUnnamed: "Set by HR",
      site: say("{Site}"),
      project: "Project",
      started: "Started",
      startedValue: (date: string, type: string) => `${date} · ${type}`,
      employmentTypes: {
        permanent: "permanent",
        contract: "contract",
        casual: "casual",
        daily: "daily",
      },
      pay: "Pay and pension",
      bank: "Bank",
      pension: "Pension",
      taxState: "Tax state",
      rent: "Rent declared",
      rentValue: (amount: string) => `${amount} a year`,
      identity: "Identity and contact",
      nin: "NIN",
      /** Owner decision 8: a NIN is on file or missing, never "verified". */
      ninOnFile: "On file",
      ninMissing: "Missing",
      phone: "Phone",
      nextOfKin: "Next of kin",
      requests: "Your requests",
      noRequests:
        "No requests yet. If something here is wrong, request a change and HR will check it.",
      requestChange: "Request a change",
      bankNote:
        "Bank changes need HR approval and wait 72 hours before your pay goes to the new account.",
      signOut: "Sign out",
      bankRequest: (bank: string, masked: string) => `Bank change to ${bank} ${masked}`,
      bankStatus: {
        pending: "Waiting for approval",
        approved: (when: string) => `Approved. Your pay goes there from ${when}`,
        applied: "Done",
        rejected: "Not approved. Ask HR why",
        cancelled: "Withdrawn",
      },
      requestStatus: {
        open: "Waiting for HR",
        done: "Done",
        declined: "Declined",
      },
      hrNote: (note: string) => `HR: ${note}`,
      sentOn: (date: string) => `Sent ${date}`,
    },
    /**
     * The location and selfie notices (slice 3.1; notice wording since slice 9.3, CLAUDE.md rule 9:
     * a reading is recorded, never consent). The notices themselves are in ./consent.ts.
     */
    consent: {
      title: "Location and selfie",
      meLink: "Location and selfie",
      meLinkHint: "What the app records when you clock in, and why.",
      intro:
        "Clocking in on your phone records your location and takes a selfie. Read each notice before your first clock-in.",
      declineNote:
        "If you would rather not clock in with your phone, tell your supervisor: they clock you in and out instead. Nothing else changes.",
      agree: "I have read this",
      agreePending: "Saving…",
      withdraw: "Withdraw my reading",
      withdrawPending: "Withdrawing…",
      agreedOn: (date: string) => `You read this on ${date}`,
      notAgreed: "Not read yet",
      withdrawnOn: (date: string) => `You withdrew your reading on ${date}`,
      agreed: "Saved. You read this notice.",
      withdrawnDone: "Withdrawn. Your supervisor clocks you in from now on.",
      left: "You have left this company, so you can't record this.",
      failed: "That was not saved. Try again in a minute.",
    },
    /** The worker inbox (slice 3.1). */
    inbox: {
      title: "Inbox",
      open: "Inbox",
      openUnread: (count: number) => `Inbox, ${count} unread`,
      empty: "No messages yet. When your company sends you something, it shows here.",
      unread: "New",
      markRead: "Mark as read",
      markAllRead: "Mark all as read",
      marking: "Saving…",
      marked: "Marked as read.",
      openLink: "Open",
      failed: "That didn't work. Try again in a minute.",
    },
    change: {
      title: "Request a change",
      intro: "Tell HR what is wrong or out of date. HR checks it and updates your record.",
      topic: "What do you want to change?",
      topicRequired: "Choose what you want to change.",
      topics: {
        bank: "Bank details",
        name: "My name",
        phone: "Phone number",
        email: "Email address",
        next_of_kin: "Next of kin",
        nin: "NIN",
        tax_pension: "Tax or pension",
        work: say("Work details (department, {site}, line manager)"),
        other: "Something else",
      },
      details: "What should change?",
      detailsHint:
        "Write it in your own words. Don't type your NIN, account, pension or phone numbers here. HR will ask you for them.",
      detailsRequired: "Tell HR what should change.",
      detailsShort: "Write a few more words so HR knows what to change.",
      detailsLong: "Keep it to 500 characters or fewer.",
      detailsNumbers:
        "Leave out long numbers such as your NIN, account, pension or phone number. HR will ask you for them.",
      plainText: "Use plain text, without < or >.",
      submit: "Send to HR",
      pending: "Sending…",
      sent: "Sent to HR. You can follow it under Your requests on your profile.",
      tooMany:
        "You already have 5 requests waiting for HR. Wait for HR to deal with them, then try again.",
      bankName: "Bank name",
      bankNameHint: "For example GTBank.",
      bankNameRequired: "Enter the bank name.",
      accountName: "Account name",
      accountNameHint: "The name on the account.",
      accountNameRequired: "Enter the name on the account.",
      accountNameNoLinks: "Enter the name only, without a web address.",
      accountNumber: "Account number",
      accountNumberHint: "10 digits.",
      accountNumberInvalid: "Bank account numbers are 10 digits.",
      bankRequired: "Choose your bank from the list.",
      checkFirst: "Wait for the bank to show the name on the account.",
      checkAgain: "Check the account again: the bank check has expired or the details changed.",
      testLookup: "Test lookups can't be used for real bank details.",
      reason: "Reason (optional)",
      reasonHint: "For example: I moved to a new bank.",
      tooLong: (max: number) => `Keep it to ${max} characters or fewer.`,
      bankSubmit: "Send for approval",
      bankSent:
        "Sent for approval. Once HR approves it, your pay goes to the new account 72 hours later.",
      bankWaiting:
        "You already have a bank change waiting. HR must approve or reject it before you send another.",
      bankTooOften: (max: number) =>
        `You have sent ${max} bank changes in the last 24 hours. Try again tomorrow, or ask HR.`,
      left: "You have left this company, so you can't request changes.",
      failed: "That was not sent. Try again in a minute.",
      back: "Back to my profile",
    },
    /** Clock in and out (slice 3.5), per the WkClock and WkHome boards. */
    clock: {
      titleIn: "Clock in",
      titleOut: "Clock out",
      steps: "Steps",
      stepLocation: "Location",
      stepSelfie: "Selfie",
      stepDone: "Done",
      breakTitle: "Break",
      breakStart: "Start break",
      breakEnd: "End break",
      onBreak: "You are on a break. End it when you're back.",
      breakHint: "Tap when your break starts and when it ends.",
      breakQuestion: (minutes: number) =>
        minutes === 60
          ? "Did you take your 1-hour break?"
          : `Did you take your ${minutes}-minute break?`,
      breakYes: "Yes, I took it",
      breakNo: "No, I didn't",
      breakSaved: "Saved on this phone. It is sent when there's a network.",
      locating: "Finding your location",
      locatingHint: "This takes up to 20 seconds. Stay outside if you can.",
      distance: (distance: string) => say`You are ${distance} from the {site}`,
      insideLine: (site: string, next: string) => `Inside ${site}. ${next}`,
      nextSelfie: "Next, take a selfie.",
      nextIn: "Tap to clock in.",
      nextOut: "Tap to clock out.",
      insideMapLabel: say("You are inside the {site} area"),
      outsideLine: "You can still clock in. Your supervisor will check it. Why are you outside?",
      outsideLineOut:
        "You can still clock out. Your supervisor will check it. Why are you outside?",
      reasonGroup: "Reason",
      noteLabel: "Tell your supervisor more (optional)",
      sendAnyway: "Send anyway",
      checkAgain: "Check location again",
      takeSelfie: "Take selfie",
      clockInNow: "Clock in",
      clockOutNow: "Clock out",
      noSiteTitle: say("No {site} to check"),
      noSiteLine: say(
        "You have no shift or {site} right now. You can still clock in. Your supervisor will check it.",
      ),
      noGeofenceLine: (site: string) =>
        say`${site} has no {site} area set yet. You can still clock in. Your supervisor will check it.`,
      locationFailedTitle: "We couldn't find your location",
      locationDenied:
        "Location is blocked for this app. Allow location in your phone's settings, then try again.",
      locationTimeout: "Your phone didn't find a location in 20 seconds. Go outside and try again.",
      tryAgain: "Try again",
      sendWithoutLocation: "Send without location",
      selfieHint:
        "Put your face in the oval. The photo is small and used only to confirm it is you.",
      cameraLabel: "Camera preview",
      capture: "Capture and clock in",
      usePhoto: "Use a photo instead",
      cameraFailed: "The camera didn't open. Use a photo instead.",
      photoFailed: "That photo couldn't be used. Try again.",
      skipSelfie: "Clock in without a selfie",
      saving: "Saving…",
      clockedInAt: (time: string) => `Clocked in at ${time}`,
      clockedOutAt: (time: string) => `Clocked out at ${time}`,
      savedOffline: "Saved on phone. Will send when network returns.",
      sending: "Sending…",
      sent: "Sent to your company.",
      noteOutside: (reason: string | null) =>
        reason
          ? say`Sent for review because you were outside the {site}. Reason: ${reason}.`
          : say("Sent for review because you were outside the {site}."),
      noteInsideSelfie: say("Inside the {site}, selfie taken. Have a good shift."),
      noteInside: say("Inside the {site}. Have a good shift."),
      noteNoSelfie: "Sent without a selfie. Your supervisor will check it.",
      noteOut: "Clocked out. See you next shift.",
      noteNoSite: say("Sent for review because there was no {site} to check."),
      noteNoLocation: "Sent for review because there was no location.",
      backHome: "Back to home",
      consentTitle: "Before you clock in",
      consentLine: say(
        "We record your location when you clock in, to check you are at your {site}. Read the notice below to clock in on your phone. If you would rather not, your supervisor clocks you in and out.",
      ),
      consentDeclined:
        "You haven't read the location notice, so your supervisor clocks you in and out. You can read it at any time.",
      shiftsOff: "Clock-in is switched off for your company. Ask your supervisor.",
      left: "You have left this company, so you can't clock in.",
      noQueue:
        "This phone can't save clock-ins (private browsing or storage blocked). Use a normal browser window.",
      failed: "That wasn't saved. Try again.",
      refused:
        "Your company's system didn't accept this clock-in or clock-out. Ask your supervisor to clock you in.",
      /** The punch list under the clock screen (slice 11.3): each punch and where it is. */
      punchListTitle: "Your recent clock-ins and clock-outs",
      punchListEmpty: "No clock-ins yet.",
      stateSaved: "Saved on phone",
      stateSent: "Sent",
      stateRefused: "Not accepted",
      punchIn: "Clock in",
      punchOut: "Clock out",
      homeButtonIn: "Clock in",
      homeButtonOut: "Clock out",
      homeClockedInAt: (time: string) => `Clocked in at ${time}`,
      homeShiftHours: (start: string, end: string) => `${start} – ${end}`,
      homeShiftWhere: (post: string, site: string) => `${post} · ${site}`,
    },
    /** Crew clock-in by a supervisor (slice 3.6, SupCrew board). */
    crew: {
      homeCard: "Clock in crew",
      homeCardLine: (count: number) =>
        count === 1 ? "1 person in your crew" : `${count} people in your crew`,
      titleIn: "Clock in crew",
      titleOut: "Clock out crew",
      modes: "Clock in or out",
      modeIn: "Clock in",
      modeOut: "Clock out",
      /** "Floor crew · 07:00–19:00 · Apapa Warehouse 3". */
      subtitle: (post: string, hours: string, site: string) => `${post} · ${hours} · ${site}`,
      sitePicker: say("{Site}"),
      presentCount: (count: number, total: number) => `${count} of ${total} present`,
      outCount: (count: number, total: number) => `${count} of ${total} to clock out`,
      selectAll: "Select all",
      clearAll: "Clear all",
      markPresent: (name: string) => `Mark ${name} present`,
      markOut: (name: string) => `Mark ${name} clocked out`,
      noPhone: "No phone",
      clockedInAt: (time: string) => `Clocked in ${time}`,
      clockedOutAt: (time: string) => `Clocked out ${time}`,
      notIn: "Not clocked in",
      shiftHours: (hours: string) => `Shift ${hours}`,
      takePhoto: "Take group photo",
      photoHint: "Take the photo of the ticked crew only.",
      retakePhoto: "Group photo taken",
      photoNoConsent: (count: number) =>
        count === 1
          ? "No group photo: 1 person here hasn't read the selfie notice."
          : `No group photo: ${count} people here haven't read the selfie notice.`,
      photoFailed: "That photo couldn't be used. Try again, or send without one.",
      submitIn: (count: number) => (count === 1 ? "Mark 1 present" : `Mark ${count} present`),
      submitOut: (count: number) =>
        count === 1 ? "Mark 1 clocked out" : `Mark ${count} clocked out`,
      doneIn: (count: number, time: string) =>
        count === 1 ? `1 clocked in at ${time}` : `${count} clocked in at ${time}`,
      doneOut: (count: number, time: string) =>
        count === 1 ? `1 clocked out at ${time}` : `${count} clocked out at ${time}`,
      bySupervisor: "Each clock-in is marked by supervisor",
      yourLocation: (distance: string) => say`Your location: ${distance} from {site}`,
      noLocation: "Your location was not shared",
      photoAttached: "Group photo attached",
      noPhoto: "No group photo, so these clock-ins are flagged for review",
      notMarked: (names: string) => `Not marked: ${names}`,
      wholeCrew: "Whole crew marked",
      back: "Back to crew",
      empty: say("No one in your crew is on shift at this {site} now."),
      notOnShift: say(
        "You aren't on shift at {a site} now. Crew clock-in opens during your shift, from 2 hours before it starts.",
      ),
      notSupervisor:
        "You don't have a crew. Crew clock-in is for supervisors and line managers. Ask HR if this is wrong.",
      shiftsOff: "Clock-in is switched off for your company.",
      left: "You have left this company, so you can't clock in a crew.",
    },
    /** Patrol checkpoint scans (slice 3.8): the page a checkpoint's QR code opens. */
    checkpoint: {
      title: "Checkpoint scan",
      checking: "Checking your sign-in",
      locating: "Finding your location",
      locatingHint: "This takes up to 20 seconds.",
      noCode: "This link has no checkpoint code. Scan the code on the checkpoint again.",
      signedOut: "Sign in to the worker app, then scan the checkpoint code again.",
      signIn: "Sign in",
      notWorker: "Only workers scan checkpoints. Sign in to the worker app on your own phone.",
      failed: "We couldn't check your sign-in. Try scanning again.",
      shiftsOff: "Patrol scans are switched off for your company. Ask your supervisor.",
      left: "You have left this company, so you can't scan checkpoints.",
      consentTitle: "Read the location notice first",
      consentLine:
        "A scan records where you were. Read the location notice on the Clock screen, then scan the checkpoint again.",
      openClock: "Open Clock",
      offlineNoOwner:
        "No network, and no one has signed in on this phone yet. Scan again when you have network.",
      noQueue:
        "This phone can't save scans (private browsing or storage blocked). Use a normal browser window.",
      locationFailedTitle: "We couldn't find your location",
      locationDenied:
        "Location is blocked for this app. Allow location in your phone's settings, then try again.",
      locationTimeout:
        "Your phone didn't find a location in 20 seconds. Try again, or send it without.",
      tryAgain: "Try again",
      sendWithoutLocation: "Send without location",
      scannedAt: (time: string) => `Scanned at ${time}`,
      where: (checkpoint: string, site: string | null) =>
        site ? `${checkpoint} · ${site}` : checkpoint,
      savedOffline: "Saved on phone. Will send when network returns.",
      savedForLater: "Saved on phone. It sends the next time you open the app with network.",
      sending: "Sending…",
      sent: "Sent to your company.",
      refused: {
        unknown_checkpoint: "This code isn't a checkpoint you can scan. Tell your supervisor.",
        not_on_shift: "You aren't on a shift at this site now, so the scan wasn't recorded.",
        no_consent: "Read the location notice on the Clock screen, then scan again.",
        shifts_off: "Patrol scans are switched off for your company.",
        left: "You have left this company, so the scan wasn't recorded.",
        invalid: "This scan is more than 24 hours old or wasn't complete, so it wasn't recorded.",
        other: "Your company's system didn't accept this scan. Tell your supervisor.",
      },
      outsideNote: "You were outside the site area. Your supervisor will check it.",
      noLocationNote: "Sent without a location. Your supervisor will check it.",
      nextScan: "Scan the next checkpoint with your phone's camera.",
      backHome: "Back to home",
    },
    /** Report an incident (slice L2.17): works with no network, like a checkpoint scan. */
    incident: {
      title: "Report incident",
      checking: "Checking your sign-in",
      signedOut: "Sign in to the worker app, then report the incident.",
      signIn: "Sign in",
      notWorker: "Only workers report incidents here. Managers log them in the manager app.",
      failed: "We couldn't open the report form. Try again in a minute.",
      shiftsOff: "Incident reports are switched off for your company. Tell your supervisor.",
      left: "You have left this company, so you can't report incidents.",
      noSites:
        "You aren't mapped to a site or on a shift today, so there's nowhere to report. Tell your supervisor.",
      offlineNoOwner:
        "No network, and no one has signed in on this phone yet. Report it when you have network.",
      offlineNoForm:
        "No network, and this phone hasn't opened the report form before. Report it when you have network.",
      offlineNote: "No network. Your report is saved on the phone and sends when network returns.",
      noQueue:
        "This phone can't save reports (private browsing or storage blocked). Use a normal browser window.",
      site: "Site",
      when: "When it happened",
      kind: "Kind",
      severity: "Severity",
      severityHint: "High tells your operations manager by email.",
      titleLabel: "Title",
      titleHint: "A few words, like “Side gate forced”.",
      description: "What happened",
      descriptionHint:
        "Who, what and what you did. No phone, account or ID numbers. Your company reads this, not the client.",
      aboutSupervisor: "This is about my supervisor",
      aboutSupervisorHint: "Supervisors won't see this report. Your managers still do.",
      photos: (n: number, max: number) => `Photos (${n} of ${max})`,
      addPhoto: "Add a photo",
      removePhoto: "Remove photo",
      photoFailed: "That photo couldn't be added. Try another one.",
      photosHint: "Photos of the scene only. No location is recorded.",
      photoNoticeAgreeing: "Saving…",
      /** The photo notice's company before the server first answered (offline). */
      photoNoticeCompany: "your company",
      photoNoticeOffline:
        "To add photos, first read the photo notice. Open this page with network to do it. You can send the report without photos now.",
      photoNoticeFailed: "That was not saved. Try again in a minute.",
      photoNoticeLeft: "You have left this company, so you can't add photos.",
      send: "Send report",
      saving: "Saving…",
      future: "That time is in the future.",
      tooOld: "Only incidents from the last 14 days can be reported here. Tell your supervisor.",
      chooseSite: "Choose the site",
      chooseKind: "Choose a kind",
      savedTitle: "Report saved",
      savedOffline: "Saved on phone. Will send when network returns.",
      savedForLater: "Saved on phone. It sends the next time you open the app with network.",
      sending: "Sending…",
      sent: "Sent to your company.",
      refused: {
        not_worker: "Your company's system didn't accept this report. Tell your supervisor.",
        left: "You have left this company, so the report wasn't recorded.",
        shifts_off: "Incident reports are switched off for your company.",
        bad_site: "You can't report at that site now. Tell your supervisor.",
        bad_kind: "That kind is no longer used. Report it again with another kind.",
        too_many: "You've sent 20 reports today. Tell your supervisor instead.",
        invalid: "This report wasn't complete or is more than 14 days old, so it wasn't recorded.",
        other: "Your company's system didn't accept this report. Tell your supervisor.",
      },
      another: "Report another",
      backHome: "Back to home",
      recentTitle: "Recent reports",
      recentEmpty: "No reports in the last 14 days.",
      yours: "Yours",
      open: "Open",
      closed: "Closed",
      /** A crew supervisor's view of a worker's report at their crew's sites. */
      crewDetails: "What happened",
      photoN: (n: number) => `Photo ${n}`,
      photoUnavailable: "This photo can't be opened now. Try again with network.",
    },
    /** Queries from the line manager or HR (slice 4.6), per the WkProfile and WkHome boards. */
    queries: {
      title: "Queries",
      empty: "No queries. When your line manager sends you a query, it shows here.",
      /** The card's first line: the date to reply by, before anything else. */
      replyBy: (date: string) => `Reply by ${date}`,
      overdue: (date: string) => `Reply was due ${date}`,
      from: (name: string, date: string) => `From ${name} · ${date}`,
      replied: "Replied",
      closed: (date: string) => `Closed on ${date}`,
      withdrawn: (date: string) => `Withdrawn on ${date}`,
      outcome: "Outcome",
      you: "You",
      replies: "Replies",
      yourReply: "Your reply",
      replyHint: "Stick to facts: dates, times and what happened. No phone or account numbers.",
      addReply: "Add to your reply",
      send: "Send reply",
      sending: "Sending…",
      note: "Your reply goes to your line manager and on your HR file.",
      /** The home banner: "1 query from Kola Adebayo · reply by 2 Nov". */
      homeBanner: (count: number, from: string, date: string) =>
        count === 1
          ? `1 query from ${from} · reply by ${date}`
          : `${count} queries to reply to · first by ${date}`,
      meLink: (count: number) => (count === 1 ? "1 query open" : `${count} queries open`),
      meLinkHint: "Read and reply in Queries.",
    },
    /** Payslips (slice 5.5), per the WkPayslip board: released payslips only. */
    payslips: {
      title: "Payslips",
      empty:
        "No payslips yet. Your payslip shows here on pay day, once your company releases payroll.",
      month: "Month",
      youReceived: (month: string) => `You received · ${month}`,
      earned: "What you earned",
      grossPay: "Gross pay",
      takenOut: "Taken out",
      totalTakenOut: "Total taken out",
      employer: "Your employer also paid",
      yearToDate: "This year so far",
      incomeTax: "Income tax",
      yourPension: "Your pension",
      nhf: "Housing fund (NHF)",
      netPay: "Net pay",
      carried: (amount: string) =>
        `${amount} of deductions didn't fit this month and is still owed. HR takes it from a later pay.`,
      ruleSet: (name: string) => `Worked out with the payroll rules ${name}.`,
      download: "Download PDF",
      downloading: "Opening…",
      pdfNotReady: "The PDF is being made. Try again in a minute.",
      askHr: "Ask HR",
      askTitle: (month: string) => `Ask HR about your ${month} payslip`,
      askNote: "HR sees your question on your record and gets back to you.",
      question: "Your question",
      questionHint: "Say what looks wrong or what you want to know. No phone or account numbers.",
      send: "Send to HR",
      sending: "Sending…",
      cancel: "Cancel",
    },
    /** The worker app notice shown once after it changes (security review M2, 4 Dec 2026). */
    appNotice: {
      pending: "Saving…",
      failed: "That was not saved. Try again in a minute.",
    },
    /** "Pay so far this cycle" on the Pay page (slice PE.1, owner 4 Dec 2026). */
    payEstimate: {
      title: "Pay so far this cycle",
      /** "20 Nov to 19 Dec 2026 · pay day 25 Dec 2026". */
      period: (from: string, to: string, payDay: string) => `${from} to ${to} · pay day ${payDay}`,
      takeHome: "Estimated take-home",
      earned: "Earned so far",
      grossPay: "Gross pay",
      incomeTax: "Income tax (PAYE)",
      pension: "Your pension",
      nhf: "Housing fund (NHF)",
      other: "Other deductions",
      /** "From 12 approved days and 3 h 20 min of approved overtime." */
      counted: (days: number, overtime: string | null) =>
        `From ${days === 1 ? "1 approved day" : `${days} approved days`}${
          overtime ? ` and ${overtime} of approved overtime` : ""
        }.`,
      monthly: "Monthly pay counts the whole cycle, as your payslip does.",
      pendingNone: "No days waiting for approval.",
      /** "4 days waiting for approval would add ₦32,000 before deductions (about ₦29,100 take-home)." */
      pending: (days: number, gross: string, net: string) =>
        `${days === 1 ? "1 day" : `${days} days`} waiting for approval would add ${gross} before deductions (about ${net} take-home).`,
      pendingNothing: (days: number) =>
        `${days === 1 ? "1 day is" : `${days} days are`} waiting for approval. ${days === 1 ? "It adds" : "They add"} nothing to your pay as they stand.`,
      label: "Estimate. Your payslip is final.",
      notIncluded:
        "Bonuses, allowances and repayments HR adds when preparing payroll are not included.",
      workedOut: (time: string) => `Worked out at ${time}.`,
      offline: (time: string) => `No network. This is the figure from ${time}.`,
      refresh: "Refresh",
      refreshing: "Refreshing…",
      needsConnection: "Needs a connection.",
      noPayRate: "Your pay isn't set up in this app yet. Ask HR.",
      notAvailable: "Your pay estimate isn't available right now. Ask HR if this goes on.",
      /** Earlier cycles' days still waiting: counted, never priced (money re-review L1). */
      pendingArrears: (days: number) =>
        `${days === 1 ? "1 day" : `${days} days`} from earlier cycles ${days === 1 ? "is" : "are"} also waiting for approval, not included in the figure.`,
      paidReleased: "Your payslip for this cycle is ready.",
      weekly: "You're paid by the week. Each week's payslip shows your pay.",
      preparing:
        "Your final pay for this cycle is being prepared. Your payslip shows here once it is released.",
      notPaidHere: "Your company pays you outside this app for this cycle. Ask HR about your pay.",
      failed: "Your pay estimate couldn't load. Try again later.",
      tooMany: "Too many refreshes. Try again in a minute.",
    },
    /** Lira for crew supervisors (slice L2.21). */
    lira: {
      ask: "Ask Lira",
      askLine: "About your crew today, days and leave",
      title: "Lira",
      description: "Answers about your crew, and changes for you to confirm.",
      placeholder: "Ask about your crew…",
      send: "Ask",
      looking: "Lira is looking…",
      examples: [
        "Who is late and not in?",
        "How many days do I have to approve?",
        "Any leave waiting for me?",
      ],
      tryThese: "Try one of these:",
      offline: "Lira needs a connection.",
      offlineLink: "Open Clock in crew",
      failed: "Lira couldn't answer just now. Try again in a minute.",
      locationDenied:
        "Lira needs your location to clock in your crew. Allow location for this app in your phone's settings, or use Clock in crew.",
      locationFailed: "Your location couldn't be found. Move into the open and try again.",
      close: "Close",
    },
  }) as const;

export type WorkerMessages = ReturnType<typeof workerMessagesIn>;

/** The copy in the app's own words: sign-in, invites, the offline screens and server refusals. */
export const workerMessages = workerMessagesIn(plainSay);
