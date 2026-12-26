import "server-only";

import { setLineBreakSpec, setWorkRulesSpec } from "@/server/workforce/work-rules";
import {
  answerSwapSchema,
  claimIdSchema,
  claimShiftSchema,
  offerIdSchema,
  offerShiftSchema,
} from "@/lib/shift-swaps";
import {
  decideShiftClaimSpec,
  postOpenShiftSpec,
  swapSettingsSpec,
  takeDownOfferSpec,
} from "@/server/workforce/shift-swaps";
import { addTabletSpec, switchOffTabletSpec, tabletSwitchSpec } from "@/server/tablet/manage";
import { z } from "zod";

import { canSeeArea, hasAnyPack } from "@/lib/access";
import { lagosToday } from "@/lib/dates";
import { STOCK_MOVERS } from "@/lib/materials/stock";
import { COST_READERS } from "@/lib/revenue/costs";
import { MARGIN_READERS } from "@/lib/revenue/margins";
import { OVERHEAD_READERS } from "@/lib/revenue/overhead";
import { PEOPLE_IMPORTERS } from "@/lib/pay-access";
import {
  OWN_FIELD_READERS,
  fillOwnFieldsSpec,
  moveOwnFieldSpec,
  saveOwnFieldFileSpec,
  saveOwnFieldSpec,
} from "@/server/people/own-fields";
import {
  loadOwnFieldsForLira,
  loadReportsToForLira,
  personNameInput,
} from "@/server/lira/reads/own-fields";
import { SIGN_IN_NAME_READERS } from "@/lib/payroll/checks";
import { MANAGER_ROLES, isManagerRole, type ManagerRole, type Role } from "@/lib/roles";
import {
  askSupervisorLiraSchema,
  confirmLiraCardSchema,
  confirmSupervisorCardSchema,
} from "@/lib/lira";
import { COMPANY_BANK_REQUESTERS, COMPANY_BANK_REVEALERS } from "@/lib/company-bank";
import {
  decideCompanyBankSpec,
  requestCompanyBankSpec,
  withdrawCompanyBankSpec,
} from "@/server/billing/company-bank";
import {
  confirmSoloVerificationSpec,
  decideVerificationSpec,
  startVerificationUploadSpec,
  submitVerificationSpec,
  verificationFileLinkSpec,
  withdrawVerificationSpec,
} from "@/server/billing/bank-verification";
import { lookupBankAccountSchema } from "@/server/billing/schemas";
import { confirmSoloCompanyBankSpec } from "@/server/billing/solo-bank-change";
import { loadStatementSummary } from "@/server/business/collections/statements-data";
import {
  STATEMENT_EDITORS,
  STATEMENT_SUMMARY_READERS,
  ignoreLineSpec,
  importStatementSpec,
  previewStatementSchema,
  resolveDuplicateSpec,
  startStatementUploadSpec,
  statementFileSchema,
} from "@/server/business/collections/statements";
import { loadPayoutMatchSummary } from "@/server/business/collections/payout-matches-data";
import {
  MONTH_PATTERN,
  loadPaymentsSummary,
  monthUpTo,
} from "@/server/business/collections/payments-data";
import { approvalsWaiting } from "@/server/lira/reads/approvals";
import { crewDaysRead, crewLeaveRead, crewTodayRead } from "@/server/lira/supervisor/reads";
import { previewPublishPayslipsCapability } from "./finance-card-data";
import { changeRequestsForModel, loadOpenChangeRequests } from "./hr-card-data";
import {
  previewAdjustBalance,
  previewApproveLine,
  previewCancelLeave,
  previewCreateDepartment,
  previewLineManagerLeaveDecision,
  previewLiraAddWorker,
  previewRejectLine,
  previewResolveChangeRequest,
  previewUpdateDepartment,
  previewUpdateWorker,
} from "./hr-card-previews";
import {
  giveIdCardNoticeSpec,
  makeIdCardSpec,
  makeIdCardsSpec,
  readIdCardNoticeSpec,
  removeMyIdCardPictureSpec,
  replaceIdCardSpec,
  setIdCardsSpec,
  stopIdCardSpec,
} from "@/server/people/id-cards";
import {
  readPhotoNoticeSpec,
  removeMemberPhotoSpec,
  removeMyPhotoSpec,
  removeWorkerPhotoSpec,
  saveMyPhotoSpec,
} from "@/server/people/profile-photos";
import { liraAddWorkerSpec } from "@/server/people/lira-add-worker";
import {
  dismissBillChecklistSpec,
  dismissPayrollChecklistSpec,
  dismissSetupChecklistSpec,
  saveSetupAnswersSpec,
} from "@/server/setup/answers";
import { setDailyEmailSpec } from "@/server/home/email-preference";
import {
  LABOUR_COST_READERS,
  labourCostForRead,
  labourCostInput,
  loadLabourCost,
} from "@/server/revenue/labour-cost";
import {
  costLinesForRead,
  costLinesInput,
  loadCostLines,
  logCostSpec,
  reverseCostSpec,
  saveCostCategorySpec,
  seedCostCategoriesSpec,
  startCostEvidenceSpec,
} from "@/server/revenue/costs";
import {
  addBillSpec,
  addSupplierSpec,
  billFileLinkSpec,
  billVatSpec,
  billsNeedRequestSpec,
  cancelBillSpec,
  startBillFileSpec,
} from "@/server/revenue/bills";
import {
  confirmSupplierFileSpec,
  previewSupplierFileSpec,
  readSupplierFileSpec,
} from "@/server/revenue/bill-upload";
import {
  billBatchDownloadSpec,
  billBatchPaidSpec,
  billBatchVoidSpec,
  billBounceSpec,
  billFileMakeSpec,
  decideBillSpec,
} from "@/server/revenue/bill-payments";
import { marginsSeen } from "@/server/revenue/margins";
import {
  loadOverhead,
  overheadForRead,
  overheadInput,
  setOverheadRuleSpec,
} from "@/server/revenue/overhead";
import { saveCostGrantSpec, setCostSplitSpec } from "@/server/revenue/cost-splits";
import {
  loadOnHand,
  onHandForRead,
  postCountSpec,
  recordMovementSpec,
  saveItemSpec,
  saveStoreSpec,
  seedItemsSpec,
} from "@/server/materials/stock";
import {
  acceptManagerClockLinkSpec,
  cancelManagerClockLinkSpec,
  declineManagerClockLinkSpec,
  linkOwnRecordSoleOwnerSpec,
  startManagerClockLinkSpec,
  unlinkManagerClockLinkSpec,
} from "@/server/people/manager-clock-links";
import {
  acceptMyNoticeSpec,
  readMyAppNoticeSpec,
  recordMyPunchSpec,
} from "@/server/workforce/my-time";
import {
  cancelMyLeaveSpec,
  disputeMyDaySpec,
  downloadMyOwnPayslipSpec,
  requestMyLeaveSpec,
  withdrawMyNoticeSpec,
} from "@/server/workforce/my-self-service";
import {
  approveDaysSchema,
  liraClockInSchema,
  previewApproveDays,
  previewDecideLeave,
  previewLiraClockIn,
  previewRejectDay,
} from "./crew-card-previews";
import { liraBrief } from "@/server/lira/reads/brief";
import { collectionsCallList } from "@/server/lira/reads/call-list";
import { cashPipeline, cashPipelineInput } from "@/server/lira/reads/cash";
import { coverageInput, coverageVsContract } from "@/server/lira/reads/coverage";
import { clientHealth, clientHealthInput } from "@/server/lira/reads/client-health";
import {
  accountantPackLink,
  accountantPackLinkInput,
  serviceReportLink,
  serviceReportLinkInput,
} from "@/server/lira/reads/downloads";
import { queryDraft, queryDraftInput } from "@/server/lira/reads/query-draft";
import { openQueryDraftSchema } from "@/server/people/query-draft-link";
import { ACCOUNTANT_PACK_MAKERS, SERVICE_REPORT_MAKERS } from "@/server/reports/access";
import {
  contractsEndingRead,
  endingSoonInput,
  paymentsShortExplain,
  shortExplainInput,
  whtSummaryRead,
} from "@/server/lira/reads/money-reads";
import { billingOvertimeLeak, overtimeLeakInput } from "@/server/lira/reads/overtime-leak";
import {
  revenueLosersInput,
  revenueLosersRead,
  revenueMarginsInput,
  revenueMarginsRead,
  revenueTrendInput,
  revenueTrendRead,
} from "@/server/lira/reads/revenue";
import { stockLowRead } from "@/server/lira/reads/stock";
import { UNLOGGED_READERS, unloggedInput, workUnloggedRead } from "@/server/lira/reads/unlogged";
import { billingReadiness, invoicesReadiness } from "@/server/lira/reads/readiness";
import { helpSearchInput, helpSearchRead, setupProgressRead } from "@/server/lira/reads/guide";
import { loadAgeingSummary } from "@/server/business/collections/ageing-data";
import {
  AGEING_READERS,
  pauseRemindersPreview,
  pauseRemindersSpec,
  resumeRemindersPreview,
  resumeRemindersSpec,
} from "@/server/business/collections/reminders";
import {
  downloadCreditNotePdfSpec,
  sendCreditNotePreview,
  sendCreditNoteSpec,
} from "@/server/business/collections/credit-note-documents";
import {
  CREDIT_READERS,
  matchRefundPreview,
  matchRefundSpec,
  openWhtScanSpec,
  postCreditNotePreview,
  postCreditNoteSpec,
  recordRefundPreview,
  recordRefundSpec as recordCreditRefundSpec,
  recordWhtCreditNotePreview,
  recordWhtCreditNoteSpec,
  spreadWhtCreditNotePreview,
  spreadWhtCreditNoteSpec,
  voidWhtCreditNotePreview,
  voidWhtCreditNoteSpec,
} from "@/server/business/collections/credit-notes";
import {
  openVatProofScanSpec,
  recordVatProofPreview,
  recordVatProofSpec,
  voidVatProofPreview,
  voidVatProofSpec,
} from "@/server/business/collections/vat-proofs";
import { loadCreditNotesSummary } from "@/server/business/collections/credit-notes-data";
import {
  allocatePaymentSpec,
  applyCreditSpec,
  confirmPaymentSpec,
  keepAsCreditSpec,
  reverseAllocationSpec,
} from "@/server/business/collections/payments";
import {
  downloadReceiptPdfSpec,
  sendReceiptPreview,
  sendReceiptSpec,
} from "@/server/business/collections/receipts";
import {
  PAYOUT_MATCHERS,
  confirmPayoutMatchSpec,
  markPaidOutsideSpec,
  reversePayoutMatchSpec,
} from "@/server/business/collections/payout-matches";
import { listClients, loadClientsSummary } from "@/server/business/clients-data";
import {
  CLIENT_READERS,
  addContactSpec,
  createClientSpec,
  quickAddClientSpec,
  removeContactSpec,
  setClientStatusSpec,
  setClientTaxSpec,
  updateClientSpec,
  updateContactSpec,
} from "@/server/business/clients";
import {
  CONTRACT_EDITORS,
  CONTRACT_READERS,
  addRateCardVersionSpec,
  cancelRateCardVersionSpec,
  createContractSpec,
  saveDraftRateCardSpec,
  updateContractSpec,
} from "@/server/business/contracts";
import {
  listContracts,
  loadContractsSummary,
  organisationToday,
} from "@/server/business/contracts-data";
import {
  confirmContractDocumentSpec,
  contractDocumentLink,
  removeContractDocumentSpec,
  startContractDocumentSpec,
} from "@/server/business/contract-documents";
import {
  listContractDocuments,
  loadContractDocumentsSummary,
} from "@/server/business/contract-documents-data";
import {
  addHeadcountSpec,
  removeHeadcountSpec,
  updateHeadcountSpec,
} from "@/server/business/headcount";
import {
  contractWeek,
  loadHeadcountContext,
  loadHeadcountSummary,
} from "@/server/business/headcount-data";
import { contractIdSchema } from "@/server/business/headcount-schemas";
import { cancelJobSpec, recordJobSpec } from "@/server/business/invoicing/jobs";
import {
  loadUnbilledQueue,
  summariseQueue,
  UNBILLED_READERS,
} from "@/server/business/invoicing/unbilled";
import { defaultUpTo } from "@/lib/billing/unbilled";
import { activateContractSpec, endContractSpec } from "@/server/business/activation";
import {
  agreeRatesSpec,
  changePayWaySpec,
  startRotaSpec,
  startWithoutRatesSpec,
  takeBackRatesSpec,
  undoWriteOffSpec,
  writeOffDaysSpec,
} from "@/server/business/rates-waiting";
import {
  loadPosts,
  loadRequiredShifts,
  loadRequiredShiftsSummary,
} from "@/server/business/activation-data";
import {
  addPostSpec,
  cancelRequirementChangeSpec,
  changeRequirementSpec,
  closePostSpec,
  postIdSchema,
} from "@/server/business/live-changes";
import { loadPostDetail } from "@/server/business/live-changes-data";
import {
  advanceSetupSpec,
  completeSetupSpec,
  saveBusinessSpec,
  saveInvoicesSpec,
  savePlanSpec,
  setModulesSpec,
  setSectionsSpec,
  waitingBeforeSwitchOffSpec,
  uploadLogoSpec,
} from "@/server/identity/company-mutations";
import { decideOwnerChangeSpec, requestOwnerChangeSpec } from "@/server/identity/owners";
import {
  magicLinkSchema,
  newPasswordSchema,
  signInPasswordSchema,
  signUpSchema,
  switchOrganisationSchema,
} from "@/server/identity/schemas";
import {
  cancelSpec,
  changeRoleSpec,
  confirmPayrollApproverSpec,
  inviteSpec,
  removeSpec,
  resendSpec,
} from "@/server/identity/team";
import {
  archiveCustomRoleSpec,
  createCustomRoleSpec,
  updateCustomRoleSpec,
} from "@/server/identity/custom-roles";
import { workerSignInSchema } from "@/server/identity/worker-sign-in";
import { makeAskLiraSpec, setLiraSpec } from "@/server/lira/specs";
import { setWorkerLiraSpec } from "@/server/lira/worker/settings";
import { workerLiraChoiceSchema } from "@/lib/worker-lira";
import {
  myHoursLiraInput,
  myPayslipLiraInput,
  myShiftsLiraInput,
  readMyHours,
  readMyInboxCount,
  readMyLeaveBalance,
  readMyPayEstimate,
  readMyPayslipExplain,
  readMyShifts,
} from "@/server/lira/worker/reads";
import { previewMyDispute, previewMyLeaveRequest } from "./worker-card-previews";
import { createInvitesSpec } from "@/server/identity/worker-invites";
import { inviteBulkSpec, previewInviteBulkSpec } from "@/server/identity/worker-invite-bulk";
import { bulkApproveLeaveSpec, previewBulkLeaveSpec } from "@/server/people/leave-bulk";
import {
  bulkApproveTimesheetSpec,
  previewBulkTimesheetSpec,
} from "@/server/workforce/timesheet-bulk";
import { bulkAdjustSpec, previewBulkAdjustSpec } from "@/server/workforce/timesheet-adjust";
import { bulkReopenSpec, previewBulkReopenSpec } from "@/server/workforce/timesheet-reopen";
import {
  decideBankChangeSpec,
  requestBankChangeSpec,
  withdrawBankChangeSpec,
} from "@/server/people/bank-changes";
import {
  approveOnboardingSpec,
  cancelOnboardingSpec,
  inviteOnboardingSpec,
  resendOnboardingSpec,
} from "@/server/people/self-onboarding";
import {
  DETAIL_LINK_STAFF,
  applyDetailsSpec,
  cancelDetailLinkSpec,
  createDetailLinkSpec,
} from "@/server/people/detail-links";
import { detailLinkIdSchema } from "@/server/people/detail-links-schemas";
import { lookupWorkerBankSchema } from "@/server/people/bank-lookups";
import { CHANGE_REQUEST_HANDLERS, resolveChangeRequestSpec } from "@/server/people/change-requests";
import { createDepartmentSpec, updateDepartmentSpec } from "@/server/people/departments";
import { deleteGroupSpec, saveGroupSpec } from "@/server/people/groups";
import { deleteReportSpec, saveReportSpec } from "@/server/reports/builder";
import {
  CALENDAR_READERS,
  addEntitlementVersionSpec,
  addHolidaySpec,
  applyPresetSpec,
  copyHolidaysSpec,
  createLeaveTypeSpec,
  removeHolidaySpec,
  saveLeaveTypeSpec,
  setLeaveRulesSpec,
  setWorkWeekSpec,
} from "@/server/people/leave-setup";
import { loadHolidays, loadLeaveSetupSummary } from "@/server/people/leave-setup-data";
import { addPayItemSpec, retirePayItemSpec } from "@/server/payroll/pay-items";
import { weeklyPaySwitchSpec, weeklyPersonSpec, weeklyRunSpec } from "@/server/payroll/weekly";
import {
  addPayGradeSpec,
  addPayGradeStepSpec,
  decidePayGradeChangeSpec,
  proposePayGradeChangeSpec,
  setPayGradesSpec,
} from "@/server/payroll/pay-grades";
import { assignPayGradeSpec } from "@/server/people/pay-grade-assign";
import {
  PAYROLL_RULES_READERS,
  addRuleSetVersionSpec,
  confirmRuleSetSpec,
} from "@/server/payroll/rule-sets";
import { loadPayrollRulesSummary } from "@/server/payroll/rule-sets-data";
import {
  INVOICE_READERS,
  addManualLineSpec,
  createDraftsSpec,
  discardDraftSpec,
  postInvoiceSpec,
  addManualLinePreview,
  createDraftsPreview,
  discardDraftPreview,
  postInvoicePreview,
  refreshDraftPreview,
  removeManualLinePreview,
  refreshDraftSpec,
  removeManualLineSpec,
} from "@/server/business/invoicing/invoices";
import { loadInvoiceSummary } from "@/server/business/invoicing/invoices-data";
import {
  addDeductionPreview,
  addDeductionSpec,
  createDepositPreview,
  createDepositSpec,
  depositFromCreditPreview,
  depositFromCreditSpec,
  removeDeductionPreview,
  removeDeductionSpec,
} from "@/server/business/invoicing/deposits";
import {
  downloadInvoicePdfSpec,
  makeInvoicePdfSpec,
  postAndSendPreview,
  postAndSendSpec,
  sendInvoicePreview,
  sendInvoiceSpec,
} from "@/server/business/invoicing/invoice-sends";
import {
  BILLING_SETTINGS_READERS,
  addVatVersionSpec,
  confirmAccountantSpec,
  declareSmallBusinessSpec,
  setContractVatOffSpec,
  setContractVatSpec,
  setRemindersSpec,
} from "@/server/business/invoicing/billing-settings";
import {
  loadRebillTerms,
  REBILL_TERMS_READERS,
  setContractRebillTermsSpec,
} from "@/server/business/invoicing/rebill-terms";
import { loadBillingSettingsSummary } from "@/server/business/invoicing/billing-settings-data";
import {
  previewAddVatVersion,
  previewAllocatePaymentCapability,
  previewApplyCreditCapability,
  previewConfirmPaymentCapability,
  previewConfirmPayoutMatchCapability,
  previewKeepAsCreditCapability,
  previewMarkPaidOutsideCapability,
  previewReverseAllocationCapability,
  previewReversePayoutMatchCapability,
  previewApartHandCapability,
  previewCheckCashCapability,
  previewLinkHandCapability,
  previewRecordHandCapability,
  previewReplaceHandCapability,
  previewReverseHandCapability,
  previewUnlinkHandCapability,
} from "./billing-previews";
import {
  apartHandSpec,
  checkCashSpec,
  linkHandSpec,
  recordHandSpec,
  replaceHandSpec,
  reverseHandSpec,
  unlinkHandSpec,
} from "@/server/business/collections/hand-payments";
import { holidayYearSchema } from "@/server/people/leave-setup-schemas";
import { loadBalances, loadLeaveRequests, loadLeaveSummary } from "@/server/people/leave-data";
import {
  BALANCE_READERS,
  LEAVE_READERS,
  adjustLeaveSpec,
  cancelLeaveSpec,
  decideHrSpec,
  decideLineManagerSpec,
} from "@/server/people/leave-requests";
import {
  cancelOwnLeaveSchema,
  decideLeaveSchema,
  leaveBalancesSchema,
  leaveListSchema,
  requestLeaveSchema,
} from "@/server/people/leave-request-schemas";
import {
  applyImportFixSpec,
  cancelImportSpec,
  checkImportSpec,
  commitImportSpec,
  startImportSpec,
} from "@/server/people/imports/batches";
import { saveMappingSpec } from "@/server/people/mapping";
import {
  bulkDepartmentSpec,
  bulkEndEmploymentSpec,
  bulkLineManagerSpec,
  previewBulkEndSpec,
  previewBulkReassignSpec,
} from "@/server/people/bulk";
import { bulkMapSpec, previewBulkMapSpec } from "@/server/people/bulk-mapping";
import { checkWorkerBankSchema } from "@/server/people/schemas";
import {
  ownBankChangeSchema,
  ownBankLookupSchema,
  ownChangeRequestSchema,
} from "@/server/people/own-requests";
import { unlockSignInSpec } from "@/server/people/sign-in-status";
import { TEAM_READERS, loadTeamMembers, loadTeamSummary } from "@/server/people/team";
import { loadMyTeamSummary } from "@/server/people/team-board";
import { loadTeamRosterForLira, teamRosterInput } from "@/server/people/team-roster-read";
import { MutationError } from "@/server/identity/mutate";
import { teamAssignShiftSpec, teamRemoveAssignmentSpec } from "@/server/people/team-roster";
import {
  HR_FILE_READERS,
  QUERY_DRAFTERS,
  closeQuerySpec,
  followUpQuerySpec,
  loadQueriesSummary,
  raiseQuerySpec,
  replyToQuerySchema,
  withdrawQuerySpec,
} from "@/server/people/queries";
import {
  decideStaffIdCorrectionSpec,
  requestStaffIdCorrectionSpec,
  withdrawStaffIdCorrectionSpec,
} from "@/server/people/staff-id-corrections";
import {
  addPayRateSpec,
  cancelPayRateSpec,
  createWorkerSpec,
  PEOPLE_EDITORS,
  updateWorkerSpec,
} from "@/server/people/workers";
import { endEmploymentWithNoticeSpec, setOffboardingPolicySpec } from "@/server/people/offboarding";
import { listOffices, listSitesWithoutGeofence, loadSitesSummary } from "@/server/sites/sites-data";
import { saveAttendanceSpec, loadAttendanceSettings } from "@/server/identity/attendance-settings";
import { consentKindSchema } from "@/server/workforce/consents";
import { CONSENT_READERS, loadConsentsSummary } from "@/server/workforce/consents-data";
import { PUNCH_SUMMARY_READERS, loadTodayPunchSummary } from "@/server/workforce/clock-data";
import {
  BOARD_READERS,
  boardInputSchema,
  loadAttendanceBoard,
} from "@/server/workforce/attendance-board";
import { SELFIE_READERS, selfieLinkSchema } from "@/server/workforce/punch-selfie-link";
import {
  recordBreakSchema,
  recordPunchSchema,
  uploadSelfieSchema,
} from "@/server/workforce/punches";
import { recordCrewPunchSchema, uploadCrewPhotoSchema } from "@/server/workforce/crew";
import { CREW_SUMMARY_READERS, loadTodayCrewSummary } from "@/server/workforce/crew-data";
import { loadCrewSummary } from "@/server/workforce/crew-team";
import { recordCheckpointScanSchema } from "@/server/workforce/checkpoint-scans";
import {
  PATROL_READERS,
  loadPatrolDay,
  loadPatrolSettings,
  loadPatrolSummary,
} from "@/server/workforce/patrol-data";
import {
  PATROL_SCORERS,
  setPatrolScheduleSpec,
  stopPatrolScheduleSpec,
} from "@/server/workforce/patrol-schedules";
import { loadMissedPatrols, patrolsMissedInput } from "@/server/workforce/patrol-rounds-data";
import { previewSetPatrolSchedule } from "./patrol-previews";
import { CERTIFICATE_EDITORS, CERTIFICATE_READERS } from "@/lib/certificates/presets";
import {
  addCertificatePresetSpec,
  addCertificateSpec,
  addRoleRequirementSpec,
  archiveCertificateTypeSpec,
  confirmCertificateSpec,
  createCertificateTypeSpec,
  rejectCertificateSpec,
  remindCertificatesSpec,
  removeCertificateSpec,
  removeRoleRequirementSpec,
  startCertificateUploadSpec,
  updateCertificateTypeSpec,
} from "@/server/people/certificates";
import { credentialsExpiringInput, loadExpiringForLira } from "@/server/lira/reads/certificates";
import { previewRemindCertificates } from "./certificate-previews";
import { previewLogIncident } from "./incident-previews";
import {
  INCIDENT_READERS,
  addIncidentKindSpec,
  addIncidentNoteSpec,
  incidentPhotoLinkSchema,
  logIncidentSpec,
  reportIncidentSchema,
  updateIncidentKindSpec,
  uploadIncidentPhotoSchema,
} from "@/server/workforce/incidents";
import { incidentsSummaryInput, loadIncidentSummary } from "@/server/workforce/incidents-data";
import { markReadSchema } from "@/server/workforce/inbox";
import {
  addCheckpointSpec,
  createOfficeSpec,
  createSiteSpec,
  moveCheckpointSpec,
  renameCheckpointSpec,
  retireCheckpointSpec,
  rotateCheckpointQrSpec,
  setGeofenceSpec,
  setSiteStatusSpec,
  updateSiteSpec,
} from "@/server/sites/sites";
import {
  addOfficePostSpec,
  cancelOfficeChangeSpec,
  changeOfficePostSpec,
  closeOfficePostSpec,
} from "@/server/sites/office-posts";
import {
  ROSTER_EDITORS,
  ROSTER_SITE_ROLES,
  assignShiftSpec,
  copyLastWeekSpec,
  publishRosterSchema,
  publishRosterSpec,
  removeAssignmentSpec,
  resendPublishNoticesSpec,
} from "@/server/workforce/roster";
import { fillGapsSpec, previewFillGaps } from "@/server/workforce/roster-fill-gaps";
import { applyRotationsSpec, previewApplyRotations } from "@/server/workforce/rotation-apply";
import {
  archivePatternSpec,
  createPatternSpec,
  setWorkerRotationSpec,
  stopWorkerRotationSpec,
} from "@/server/workforce/rotations";
import {
  loadRotationsRead,
  rotationsReadInput,
  ROTATION_READERS,
} from "@/server/workforce/rotations-read";
import {
  loadMyPublishedShifts,
  loadPublicationStatus,
} from "@/server/workforce/roster-publish-data";
import {
  loadRosterCandidates,
  loadRosterSettings,
  loadRosterSites,
  loadRosterSummary,
  loadRosterWeek,
} from "@/server/workforce/roster-data";
import {
  TIMESHEET_READERS,
  addCorrectionSpec,
  adjustHoursSpec,
} from "@/server/workforce/timesheets";
import {
  approveCleanSpec,
  approveLineSchema,
  approveLineSpec,
  disputeLineSchema,
  rejectLineSchema,
  rejectLineSpec,
  reopenLineSpec,
} from "@/server/workforce/timesheet-approval";
import { loadReviewSummary, periodInput } from "@/server/workforce/timesheet-review-data";
import {
  adjustDaySpec,
  fillApproveSpec,
  previewAdjustDay,
  previewFillApprove,
} from "@/server/workforce/timesheet-fill";
import { previewStrictClean, strictCleanSpec } from "@/server/workforce/timesheet-strict";
import { PAYROLL_READERS, loadPayInputsSummary } from "@/server/payroll/inputs";
import {
  loadIntegrityChecks,
  loadMinimumWageCheck,
  loadPayrollReadiness,
  loadRunVariance,
} from "@/server/payroll/checks";
import { loadPayslipTrace, loadRunSummary } from "@/server/payroll/run-data";
import { bankFileIdSchema, downloadBankFileSpec, makeBankFileSpec } from "@/server/payroll/payouts";
import { loadPayoutSummary } from "@/server/payroll/payouts-data";
import { releaseRunSpec } from "@/server/payroll/release";
import {
  addCorrectionSpec as addPayrollCorrectionSpec,
  approveReversalSpec,
  reverseRunSpec,
} from "@/server/payroll/reversal";
import { loadCarriedDeductionsSummary } from "@/server/payroll/carried-data";
import {
  previewRefundSchema,
  recordOffsetSpec,
  recordRefundSpec,
  startRefundReceiptSpec,
} from "@/server/payroll/remittance-resolutions";
import {
  confirmSupplementSpec,
  downloadSupplementSpec,
  makeSupplementSpec,
  supplementIdSchema,
} from "@/server/payroll/supplements";
import { loadOfficialHolidayYear } from "@/server/payroll/official-holidays";
import { loadRemittanceSummary } from "@/server/payroll/remittance-data";
import {
  REMITTANCE_RECORDERS,
  previewPaymentSchema,
  receiptLinkSchema,
  recordPaymentSpec,
  remittanceIdSchema,
  setDueDaysSpec,
  startReceiptSpec,
  voidPaymentSpec,
} from "@/server/payroll/remittances";
import { PAYSLIP_PUBLISHERS } from "@/server/payroll/payslip-documents";
import { addFinalPayItemSpec } from "@/server/payroll/final-pay";
import {
  addSetOffAgreementSpec,
  finalSetOffSpec,
  startSetOffUploadSpec,
  voidSetOffAgreementSpec,
} from "@/server/payroll/set-off";
import { setHolidayPaySpec } from "@/server/payroll/holiday-pay";
import {
  declareReliefSpec,
  importOpeningSpec,
  itfFlagSpec,
  nhfNumberSpec,
  proofLinkSpec,
  recordOpeningSpec,
  recordProofSpec,
  startProofSpec,
  verifyReliefSpec,
} from "@/server/payroll/tax-records";
import { attendanceSpec } from "@/server/people/attendance";
import { loadOwnWorkerIds } from "@/server/people/own-records";
import { leaveDaysSpec } from "@/server/payroll/leave-days";
import { payExclusionSpec, paySettlementSpec } from "@/server/payroll/pay-exclusions";
import { officePaySpec } from "@/server/payroll/office-pay";
import { rotaPayExceptionSpec } from "@/server/payroll/rota-pay-exception";
import { rotationClauseSpec } from "@/server/payroll/rotation-clause";
import { annualWorkingDaysSpec } from "@/server/payroll/annual-working-days";
import {
  askHrSchema,
  downloadPayslipSpec,
  payslipIdSchema,
  publishPayslipsSpec,
} from "@/server/payroll/payslips";
import {
  acknowledgeSpec,
  addAdjustmentSpec,
  approveRunSpec,
  carryInstalmentSpec,
  createOffCycleRunSpec,
  createRunSpec,
  discardOffCycleRunSpec,
  discardRegularRunSpec,
  recalculateRunSpec,
  removeAdjustmentSpec,
  returnRunSpec,
  submitRunSpec,
} from "@/server/payroll/runs";
import {
  loadTimesheetLines,
  loadTimesheetSummary,
  summariseLines,
  timesheetRangeInput,
  timesheetSummaryInput,
} from "@/server/workforce/timesheets-data";
import { rankCandidates } from "@/lib/roster-suggestions";
import { mondayOf } from "@/lib/roster";

import {
  previewAddContact,
  previewAddRateCardVersion,
  previewCreateClient,
  previewQuickAddClient,
  previewRemoveContractDocument,
  previewSaveDraftRateCard,
  previewSetClientTax,
  previewAddHeadcount,
  previewRemoveHeadcount,
  previewUpdateHeadcount,
} from "./previews";
import { previewActivateContract, previewEndContract } from "./activation-previews";
import { upliftSummary } from "./billing-card-data";
import { previewRecordJob } from "./billing-card-previews";
import { previewIssueStock, previewLogCost } from "./revenue-card-previews";
import {
  previewApproveOnboarding,
  previewCancelOnboarding,
  previewInviteOnboarding,
  previewResendOnboarding,
} from "./onboarding-previews";
import { previewCreateSite, previewUpdateClient } from "./client-site-previews";
import {
  previewAddCheckpoint,
  previewCreateContract,
  previewCreateOffice,
  previewMoveCheckpoint,
  previewRemoveContact,
  previewRetireCheckpoint,
  previewRenameCheckpoint,
  previewSetClientStatus,
  previewSetGeofence,
  previewSetSiteStatus,
  previewUpdateContact,
  previewUpdateContract,
  previewUpdateSite,
} from "./ops-card-previews";
import { checkpointsForSite, clientNameInput, contactsForClient, siteNameInput } from "./ops-reads";
import { previewSetModules } from "./company-previews";
import {
  previewSaveAttendance,
  previewSaveBusiness,
  previewSaveInvoices,
} from "./owner-card-previews";
import { companyProfile, teamAccess } from "./owner-reads";
import {
  previewAddPayrollFinalPayItem,
  previewAddPayrollFinalSetOff,
  previewSetPayrollHolidayPay,
} from "./leavers-previews";
import {
  previewAddPost,
  previewCancelRequirementChange,
  previewChangeRequirement,
  previewClosePost,
} from "./live-change-previews";
import {
  previewAddHolidayCard,
  previewCopyHolidaysCard,
  previewCorrectionCard,
  previewCreateLeaveTypeCard,
  previewEntitlementCard,
  previewPresetCard,
  previewRemoveHolidayCard,
  previewSaveLeaveTypeCard,
  previewSetWorkWeekCard,
  previewStaffIdRequest,
  previewStaffIdWithdraw,
} from "./hr2-card-previews";
import { previewHrLeaveDecision } from "./leave-previews";
import {
  previewAcknowledgePayrollAnomalies,
  previewAddPayrollAdjustment,
  previewAddPayrollCorrection,
  previewApprovePayrollReversal,
  previewReversePayrollRun,
  previewAddRuleSetVersion,
  previewApprovePayrollRun,
  previewCarryPayrollInstalment,
  previewConfirmPayrollSupplement,
  previewCreateOffCyclePayrollRun,
  previewCreatePayrollRun,
  previewDiscardOffCyclePayrollRun,
  previewDiscardRegularPayrollRun,
  previewMakePayrollBankFile,
  previewMakePayrollSupplement,
  previewRecalculatePayrollRun,
  previewReleasePayrollRun,
  previewRemovePayrollAdjustment,
  previewRecordRemittancePayment,
  previewRemittanceOffset,
  previewRemittanceRefund,
  previewReturnPayrollRun,
  previewSubmitPayrollRun,
  previewVoidRemittancePayment,
  previewDeclarePayrollRelief,
  previewImportOpeningBalances,
  previewRecordOpeningBalance,
  previewSetItfTurnover,
  previewSetAttendance,
  previewSetOfficePayRule,
  previewSetRotaPayException,
  previewSetPayExclusion,
  previewSettleWorkerPay,
  previewAnswerLeaveDays,
  previewSetRotationClause,
  previewSetAnnualWorkingDays,
  previewSetNhfNumber,
  previewVerifyPayrollRelief,
} from "./payroll-previews";
import {
  previewBulkDepartment,
  previewBulkEnd,
  previewBulkLineManager,
  previewBulkMap,
} from "./people-bulk-previews";
import { previewBulkLeave, previewBulkTimesheet, previewInviteBulk } from "./list-bulk-previews";
import { previewCopyWeek, previewPublishWeek } from "./roster-previews";
import {
  previewRosterAssign,
  previewRosterRemove,
  previewTeamAssign,
  previewTeamRemove,
} from "./roster-card-previews";
import { loadImportReview, previewApplyImportFix, previewCommitImport } from "./import-previews";
import { previewSaveMapping } from "./mapping-previews";
import { previewApproveClean } from "./timesheet-previews";
import { reminderTextPreview, reminderTextSpec } from "@/server/business/collections/reminder-text";
import { nudgeNoShowPreview, nudgeNoShowSpec } from "@/server/workforce/no-show-nudge";
import { previewConfirmProbation } from "./probation-previews";
import { previewOffboard } from "./offboarding-previews";
import {
  PROBATION_DECIDERS,
  confirmProbationSpec,
  endProbationSpec,
  loadProbationDue,
  probationDueInput,
  setProbationPolicySpec,
} from "@/server/people/probation";
import { setDocumentStyleSpec } from "@/server/pdf/document-style-specs";
import {
  logRiskSpec,
  recordReadingSpec,
  retireKpiSpec,
  saveKpiSpec,
  updateRiskSpec,
} from "@/server/projects/kpis";
import {
  saveProjectSpec,
  setProjectMemberSpec,
  setProjectWorkSpec,
} from "@/server/projects/projects";
import { previewScopeChange } from "@/server/projects/lira-scope-change";
import {
  decideBudgetLineSpec,
  removeBudgetLineSpec,
  saveBudgetLineSpec,
} from "@/server/projects/budget";
import { previewProjectPlan, projectPlanSpec } from "@/server/projects/lira-plan";
import {
  projectInput,
  projectRequiredInput,
  projectsBudgetRead,
  projectsKpisOffTrackRead,
  projectsOverdueTasksRead,
  projectsStatusRead,
} from "@/server/lira/reads/projects";
import { PROJECT_READERS } from "@/lib/projects";
import {
  decideReviewSpec,
  issueReviewLinkSpec,
  removeMilestoneSpec,
  requestReviewSpec,
  setMilestoneSpec,
  stopMilestoneBillingSpec,
} from "@/server/projects/reviews";
import { setCompanyWordsSpec } from "@/server/identity/company-words-spec";
import { setCompanyBriefSpec, setMyBriefSchema, setMyBriefSpec } from "@/server/brief/settings";
import {
  setAlertHoursSpec,
  setCompanyChatGroupsSpec,
  setCompanyChatSpec,
} from "@/server/chat/settings";
import { setAppModeSpec } from "@/server/identity/app-mode";
import { CHECKLIST_READERS } from "@/lib/checklists";
import { LETTER_MANAGERS } from "@/lib/letters";
import { checklistsLeftInput, loadChecklistsLeftForLira } from "@/server/lira/reads/checklists";
import { loadUnansweredForLira, unansweredInput } from "@/server/lira/reads/letters";
import {
  archiveChecklistTemplateSpec,
  markChecklistTaskSpec,
  saveChecklistTemplateSpec,
  startChecklistSpec,
  stopChecklistSpec,
} from "@/server/people/checklists";
import {
  archiveLetterTemplateSpec,
  paperLetterSpec,
  previewLetterSpec,
  remindLettersSpec,
  saveLetterTemplateSpec,
  sendLetterSpec,
  stopPolicySpec,
  withdrawLetterSpec,
} from "@/server/people/letters";
import {
  closeOfferSpec,
  joinOfferSpec,
  offerLinkSpec,
  previewOfferSpec,
  sendOfferSpec,
  withdrawOfferSpec,
} from "@/server/people/offers";

import { previewMarkChecklistTask } from "./checklist-previews";
import { previewRemindLetters } from "./letter-previews";
import {
  assignTrainingSpec,
  confirmTrainingSpec,
  courseStatusSpec,
  refuseTrainingSpec,
  saidDoneSchema,
  saveCourseSpec,
} from "@/server/people/training";
import { setHeadcountSpec } from "@/server/people/headcount";
import {
  decideGoalSpec,
  editGoalSpec,
  goalProgressSpec,
  progressSchema,
  proposeGoalSchema,
  setGoalSpec,
  withdrawGoalSchema,
} from "@/server/people/goals";
import {
  addApplicantSpec,
  attachCvSpec,
  deleteApplicantSpec,
  holdSpec,
  noteSpec,
  openingStatusSpec,
  publicPageSpec,
  saveOpeningSpec,
  stageSpec,
  startCvSpec,
  updateApplicantSpec,
} from "@/server/people/hiring";
import {
  addReviewPeopleSpec,
  archiveReviewFormSpec,
  managerReviewSpec,
  reviewNoteSpec,
  saveReviewFormSpec,
  selfReviewSchema,
  signReviewSchema,
  startRoundSpec,
} from "@/server/people/reviews";
import {
  decidePayReviewSpec,
  previewPayReviewSpec,
  proposePayReviewSpec,
} from "@/server/payroll/pay-reviews";
import { EQUIPMENT_READERS } from "@/lib/equipment";
import { STAFF_DOCUMENT_MANAGERS } from "@/lib/staff-documents";
import { equipmentInput, loadEquipmentForLira } from "@/server/lira/reads/equipment";
import {
  answerSchema,
  archiveEquipmentKindSpec,
  equipmentFileSpec,
  equipmentOnPaperSpec,
  findEquipmentPersonSpec,
  findEquipmentSpec,
  recordEquipmentSpec,
  saveEquipmentItemSpec,
  saveEquipmentKindSpec,
  stopEquipmentItemSpec,
  undoEquipmentSpec,
} from "@/server/people/equipment";
import { submitSurveySchema } from "@/lib/surveys";
import { closeSpec, deleteSpec, openSpec, saveSpec } from "@/server/surveys/specs";
import {
  cancelExpenseSpec,
  costExpenseSpec,
  decideExpenseSpec,
  expenseSettingsSpec,
  paidOutsideExpenseSpec,
  undoPaidOutsideExpenseSpec,
  submitExpenseSchema,
  withdrawExpenseSchema,
} from "@/server/people/expenses";
import { decideExtraSpec, extraStepSpec } from "@/server/people/extra-approvals";
import { decideStandInSpec, endStandInSpec, setStandInSpec } from "@/server/people/stand-ins";
import { branchLimitSpec } from "@/server/identity/branch-limit";
import {
  assignBranchSchema,
  decideBranchHoursSchema,
  decideBranchLeaveSchema,
  publishBranchSchema,
  removeBranchSchema,
} from "@/server/people/branch-schemas";
import {
  enrolmentSpec,
  healthPlanSpec,
  healthSwitchSpec,
  removeEnrolmentSpec,
} from "@/server/people/health-plans";
import { savePensionLayoutSpec } from "@/server/payroll/pension-layouts";
import {
  contractorsSwitchSpec,
  contractorSpec,
  contractorAccountSpec,
  contractorBounceSpec,
  contractorAccountDecisionSpec,
  contractorPaymentSpec,
  contractorPaymentDecisionSpec,
  contractorFileSpec,
  contractorDownloadSpec,
  contractorVoidSpec,
  contractorPaidSpec,
} from "@/server/payroll/contractors";
import { documentsInput, loadDocumentsForLira } from "@/server/lira/reads/staff-documents";
import {
  addDocumentSchema,
  addDocumentSpec,
  archiveDocumentTypeSpec,
  cancelDocumentRequestSpec,
  checkDocumentSpec,
  correctDocumentSpec,
  findDocumentPersonSpec,
  openDocumentSchema,
  openDocumentSpec,
  requestDocumentsSpec,
  saveDocumentTypeSpec,
  startDocumentUploadSchema,
  startDocumentUploadSpec,
} from "@/server/people/staff-documents";
import { setReminderSpec } from "@/server/identity/reminders";
import { setStaffPartSpec } from "@/server/identity/staff-parts";
import { addStageSpec, markStageDoneSpec, setProjectToolsSpec } from "@/server/projects/simple";
import {
  decideScopeChangeSpec,
  raiseScopeChangeSpec,
  setProjectScopeSpec,
} from "@/server/projects/scope";
import {
  applyTemplateSpec,
  movePhaseSpec,
  myChecklistTickSchema,
  myTaskDoneSchema,
  removePhaseSpec,
  saveChecklistItemSpec,
  savePhaseSpec,
  saveTaskSpec,
  setDependencySpec,
  setTaskStatusSpec,
  tickChecklistItemSpec,
} from "@/server/projects/tasks";

import { closeCompanySpec, reopenCompanySpec } from "@/server/data-export/closure";
import { acceptDpaSpec } from "@/server/legal/dpa";
import {
  buyLiraPackSpec,
  cancelPlanSpec,
  choosePlanSpec,
  extendTrialSpec,
  payInvoiceSpec,
  startPlanNowSpec,
  undoCancelSpec,
} from "@/server/billing/subscriptions";
import {
  addLabelSchema,
  addNoteSchema,
  companyIdSchema,
  companyReasonSchema,
  creditInvoiceSchema,
  extendTrialSchema as adminExtendTrialSchema,
  provisionSchema,
  removeLabelSchema,
  reviewPaymentSchema,
  setDiscountSchema,
  setModuleSchema,
  setPlanSchema,
  adminAddSchema,
  adminChangeRoleSchema,
  adminInviteIdSchema,
  adminJoinCreateSchema,
  adminJoinSignInSchema,
  adminRemoveSchema,
  adminRequestSchema,
  adminSignInSchema,
  adminTotpCodeSchema,
  adminTotpEnrolSchema,
} from "@/server/admin/schemas";
import {
  announcementIdSchema,
  announcementSchema,
  featureSchema,
  maintenanceSchema,
} from "@/server/admin/platform-schemas";
import {
  supportFindSchema,
  supportInviteSchema,
  supportLoginSchema,
  supportWorkerSchema,
} from "@/server/admin/support-schemas";
import {
  buyingSwitchSpec,
  decidePurchaseSpec,
  firstApproverSpec,
  savePurchaseSpec,
  startQuoteSpec,
  withdrawPurchaseSpec,
} from "@/server/business/purchases";

import { fromSpec, viewerAccess, viewerSeesPay, type ActionRef, type Capability } from "./types";

/**
 * Every capability the product has, by stable name (slice 2.1, Lira groundwork; the rules are in
 * ./types.ts and docs/LIRA.md). Each exported Server Action in a `"use server"` module under
 * src/ must appear here exactly once (tests/unit/capabilities/registry.test.ts), so a new action
 * can't ship without a name, a description, its roles and its kind.
 *
 * Adding an action: register it next to its module's other entries, take `input` and `roles`
 * from its `mutate()` spec with `fromSpec`, and give a write that changes several rows or money
 * a `preview` (./previews.ts) before marking it `agent: true`.
 */

/** Slice LW.1: the owner or HR attests the worker signed it, with the paper in hand. */
const SET_OFF_AGREEMENT_NOTE =
  "A worker's signed set-off agreement is recorded by the owner or HR on the screen, with the signed paper in hand (slice LW.1, employment lawyer 4 Dec 2026). Lira never involved.";

const NO_PAYROLL =
  "Lira never changes, approves or releases payroll (docs/PHASE_5.md decision 8); it only prepares a regular run and submits a draft for approval, as cards (docs/LIRA.md decision 6).";

const TAX_RECORDS_NOTE =
  "Opening balances, reliefs and their proofs change what PAYE withholds: a person enters and verifies them with the documents in hand (docs/PHASE_5.md decision 8).";

const STATEMENT_NOTE =
  "Statement files and lines carry payers' and workers' names and account details: the owner or Finance imports and decides them on the screen; Lira reads counts only (docs/PHASE_6.md decision 29).";

const PAYOUT_MATCH_NOTE =
  "Saying which bank debit paid which payroll file, or that a worker was paid outside it, is the owner's or Finance's decision on the screen; Lira never confirms payments or moves money (docs/PHASE_6.md decision 29).";

const PAYMENT_NOTE =
  "Confirming that a bank credit paid an invoice, changing or reversing an allocation, keeping money as credit and applying credit are the owner's or Finance's decisions on the screen; the server confirms only exact matches; Lira never confirms payments or moves balances (docs/PHASE_6.md decision 29).";

const HAND_NOTE =
  "Saying a client paid before the bank statement shows it, reversing that, checking cash and saying which bank credit is the same money are the owner's or Finance's own word, given on the screen (slice 13.8); never through Lira, and the database refuses a Lira card (MLHE0).";

const CREDIT_NOTE_NOTE =
  "Crediting an invoice, refunding client credit and recording or voiding a client's WHT credit note change what a client owes or holds: the owner's or Finance's decision on the screen, with a reason; Lira never credits invoices or moves balances (docs/PHASE_6.md decision 29).";

const REMITTANCE_NOTE =
  "Recording a statutory remittance is a person's step with the bank's receipt in hand; Lira never records payments or moves money (docs/LIRA.md).";

const payslipInput = z.object({ payslipId: z.uuid() });

const at = (module: string, name: string): ActionRef => ({
  module: `src/server/${module}.ts`,
  export: name,
});

const CONTRACTORS_NOTE =
  "Contractor payments are kept on screen; Lira doesn't read or change them (slice 3.10).";
const SURVEYS_NOTE = "Surveys are run and answered on screen; Lira doesn't read them (slice 5.5).";
const HEALTH_REGISTER_NOTE =
  "The health plan register and pension file columns are kept on screen; Lira doesn't read or change them (slice 3.8).";
const ALLOWANCES_NOTE = "Allowances change what people are paid, so they are set on screen.";
const GRADES_NOTE =
  "Pay grades change what people are paid, so they are set and approved on screen.";
const EXPENSES_NOTE =
  "Expense claims are sent and approved on screen; Lira never approves or pays (slice 3.2).";
const BUYING_NOTE =
  "Purchase requests are sent and approved on screen; Lira never takes part (slice 6.2).";
const AUTH = "Sign-in and account flows are never run by the agent.";
const ADMIN_PORTAL = "Metalira's own admin portal: Lira is never involved (docs/ADMIN_PORTAL.md).";
const CHAT =
  "People's own words to each other: Lira never reads or sends a chat, nor switches it (docs/PHASE_14.md).";
const BRIEF =
  "The morning brief is a person's own, switched on its screens; asking Lira never changes it (docs/PHASE_14.md).";
const NO_PREVIEW = "Changes several rows or money and has no preview yet.";
const SECOND_APPROVER = "Decides a two-person request: the agent is never the second approver.";
const REVEAL = "Shows personal data in full: the agent sees masked values only.";
/** Slice L2.16: certificate types are set up on screen (Claude default under the owner's delegation, 4 Dec 2026). */
const OWN_FIELDS_ON_SCREEN =
  "The company's own fields are set up and filled in on screen; the database refuses any request carrying a Lira card (slice 2.5).";

const CERTIFICATE_SETUP =
  "Certificate types and the roles that need them are set up in Settings > Certificates, where the person sees the whole list.";
/** Slice 7.6: Lira logs one cost (costs.log) and reads margins; the rest stays on the Costs page. */
const COSTS_LATER =
  "On the Costs page only: Lira logs one cost with its costs.log card and reads costs through the margins (slice 7.6).";
/** Slice 7.6: Lira reads low stock (stock.low) and issues one item (stock.issue); the rest stays on screen. */
const STOCK_LATER =
  "On the Stores page only: Lira reads low stock (stock.low) and issues one item to a site with its stock.issue card (slice 7.6).";
/**
 * Slice 8.6: Lira adds phases, tasks, KPIs, readings, risks and a first scope only through its
 * projects.plan pick card; every other project change stays on the Projects pages.
 */
/** Slice 8.6: Lira's project reads, by manager role; the Projects pack through `packs`. */
const PROJECT_LIRA_READERS: readonly ManagerRole[] = (PROJECT_READERS as readonly Role[]).filter(
  isManagerRole,
);
const PROJECTS_LATER =
  "On the Projects pages: Lira drafts new items only through its projects.plan card (slice 8.6, docs/PHASE_8.md) and scope change requests through projects.raise_scope_change (slice 8.8); it never edits, removes or decides.";
/** Slice 8.4: budgets and amounts are entered by a person only; Lira never sets them (Phase 8). */
const PROJECT_BUDGET_PERSON =
  "Budget lines and their amounts are entered by a person on the project page: the agent never sets costs, budgets or amounts (docs/PHASE_8.md).";
/** Slice 8.5: milestones and phase sign-off stay with people on the project page. */
const PROJECT_MILESTONE_PERSON =
  "A milestone's amount is entered by a person on the project page, and a phase is signed off by a person (never the one who asked) or by the client through its link: the agent never sets amounts or signs a phase off (docs/PHASE_8.md).";
/** Slice L2.16: certificate numbers and files never reach the model. */
const CERTIFICATE_FILE =
  "Certificate numbers and files never reach the agent: they are added and opened on screen only.";
const CERTIFICATE_CHECK =
  "Checking a worker's own upload means looking at the file, which never reaches the agent: confirm and reject stay on the person page (owner, 4 Dec 2026).";
const BANK_VERIFICATION =
  "Bank account verification is a person's on screen (slice 9.5): one sends the documents, another checks and approves them; Lira never sees identity or company documents (docs/LIRA.md safety rules).";
const SOLO_BANK =
  "Changes the company bank account without a second approver (FP.3): kept to the owner, after signing in again. The agent may only say a change is on hold and link to Settings.";
const ID_CARDS =
  "ID cards and their pictures are handled on screen by a person, never through Lira.";
const OFFERS_NOTE =
  "Slice 2.2b: job offers are done on screen only. Lira isn't told of them, and the database refuses it (MLJF0).";
const CHECKLISTS_NOTE =
  "Lira ticks or skips one ordinary task at a time, as a card, and nothing else (slice 2.3). The database refuses the rest.";
const REPORTS_NOTE = "Built reports are made on screen. Lira gets nothing new (wave 4).";
const GROUPS_NOTE = "Saved groups are made on screen. Lira gets nothing new (wave 4).";
const LETTERS_NOTE =
  "Lira never writes, sends, opens, signs, declines or withdraws a letter, and never reads what one says (slice 2.2a). The database refuses it too.";
/** What a person's own answer names; each action has its own fields beside it. */
const ownLetterInput = z.object({ letterId: z.uuid() });
const STAFF_DOCUMENTS =
  "Staff documents are handled on screen by a person. Lira never adds, checks, asks for, corrects or opens one.";
const EQUIPMENT =
  "Equipment is recorded on screen, with the thing in your hand. Lira never gives, takes back, confirms or changes anything in the register.";
const HIRING = "Hiring holds job applicants' own details, so it is done on screen.";
const TRAINING =
  "Training is given and confirmed on screen by a person. Lira never adds, assigns, confirms or cancels a course.";
const GOALS =
  "Goals are set, approved and updated on screen by a person. Lira never adds, approves or changes one.";
const REVIEWS =
  "Reviews are written, shared and signed on screen by a person. Lira never reads or writes one.";
const PICTURE = "Profile pictures are changed on screen by a person, and never reach the model.";
const PAY_REVIEW_NOTE = "Pay reviews are done on screen. Lira never reads or changes them.";
const HEADCOUNT_NOTE = "The headcount plan is kept on screen. Lira never reads or changes it.";
const LOOKUP =
  "Exposes an account holder's name from the bank network (personal data), and each lookup is rate-limited and may cost money: people only.";
const RATES = "Changes what clients are billed (kind money): kept to people.";
const FILES = "Takes a file from the person's device: uploads are made on the screen.";
const OPEN_FILE = "Hands out a link to a stored file: the agent never opens or passes on files.";
const GO_LIVE =
  "Makes a contract live or ends it, which starts or stops rotas and billing: kept to people for now (the owner may enable it later).";
const BEFORE_RATES =
  "Prices work already done, or says it won't be billed: a person enters and confirms it on the contract's page (slice 13.7). The database refuses it from a Lira card.";
const LIVE_CHANGE =
  "Changes a live contract's staffing over several dated rows, which rotas and billing follow: kept to people for now (the owner may enable it later).";
const OFFICE_POSTS =
  "Sets up an office's posts and hours, which its rotas follow: screen only, owner decision 9 (slice HO.2).";
const QUERY_DECISION =
  "A query is a disciplinary record about a person: raising, following up and closing one are a manager's decision.";
// Owner decision 44 (3 Dec 2026) reversed the Phase 4 rule for Lira's own cards only: the
// fill-and-approve card (L2.7), the one-day decision cards (role parity HR) and the strictly clean
// days card (L2.15, timesheets.approve_clean_strict). The screen's bulk approvals and reopening
// stay with people.
const APPROVE_TIMESHEET =
  "Approving, rejecting or reopening a day decides what a person is paid and a client is billed: a person's decision, with the preview on the screen. Lira's own cards (fill-and-approve, one day, strictly clean days) are the owner's named exceptions (decision 44).";
const BULK_PEOPLE =
  "Changes many employees at once (owner decision, slice U.1): a person confirms the preview on the screen.";
const BULK_LIST =
  "Approves, resends or cancels many rows at once (owner decision, slice U.2): a person confirms the preview on the screen.";
const ADJUST_HOURS =
  "The screen's Adjust hours form (slice TS.1): Lira corrects a day through its own card, timesheets.correct.";
const BULK_ADJUST =
  "Corrects many timesheet days at once (slice TS.1, owner's plan of 5 Dec 2026): a person confirms the preview on the screen; no Lira card in this slice.";
const BULK_REOPEN =
  "Reopens many approved timesheet days at once (slice TS.3, owner, 12 Dec 2026): a person confirms the preview on the screen; never a Lira card.";
const ONBOARDING =
  "Grants access or adds an employee with personal data (slice U.4): kept to the owner and HR.";
/** Slice 11.11: links that let an employee send personal data; never Lira (docs/PHASE_11.md). */
const DETAIL_LINKS =
  "Asks an employee for personal data by link and applies what they send: the owner, a super admin and HR, on screen only (slice 11.11).";
const PERSONAL =
  "Takes personal data (NIN, bank, RSA PIN) as input: the agent sees masked values only.";

/** A contract's id, for the document reads. */
const contractIdInput = z.object({ contractId: z.uuid("Choose a contract") });

/** An attached employee file (slice L2.5). */
const importReviewInput = z.object({ batchId: z.uuid("Attach the employee file again.") });
const documentIdInput = z.object({ documentId: z.uuid("Choose a document") });

/** A site and week on the roster (slice 3.2). */
const rosterWeekInput = z.object({
  siteId: z.uuid("Choose a site"),
  weekStart: z.iso.date("Choose a week").optional(),
});
/** One site and, optionally, a day (today in the company's zone when left out; slice 3.8). */
const patrolDayInput = z.object({
  siteId: z.uuid(),
  day: z.iso.date("Choose a day").optional(),
});
/** The worker's own published shifts, at most 62 days (slice 3.3). */
const myShiftsInput = z
  .object({ from: z.iso.date("Choose a day"), to: z.iso.date("Choose a day") })
  .refine((v) => v.from <= v.to, "Choose a from day on or before the to day");
const rosterSummaryInput = z.object({ weekStart: z.iso.date("Choose a week").optional() });
const rosterSuggestionsInput = z.object({
  postId: z.uuid("Choose a post"),
  date: z.iso.date("Choose a day"),
});

const RECORD_JOB =
  "Cancelling a job takes away billable work (kind money): kept to people, with their reason, on the Jobs tab.";

/** Slice L2.13 (decision 47): the uplift read's input; the contract by its words, never an id. */
const upliftInput = z.object({
  contract: z
    .string()
    .max(200)
    .optional()
    .default("")
    .describe("The contract, by its reference (CTR-0002) or name."),
  client: z.string().max(200).optional().default("").describe("The client, by name."),
  percent: z.string().max(20).describe("The change, like +12% or -5% (from -50% to +100%)."),
  from: z.string().max(10).describe("The day the new rates would start, YYYY-MM-DD, after today."),
  overtime: z
    .string()
    .max(20)
    .optional()
    .default("")
    .describe('"no" to leave overtime rates as they are.'),
});

/** The unbilled read: up to a day (the latest month end when left out) and some clients. */
/** billing.cash_pipeline (L2.3): every role that reads at least one of its stages. */
const CASH_PIPELINE_READERS = ["owner", "super_admin", "admin", "finance", "ops_manager"] as const;

/** payments.summary (L2.3, decision 40): "what came in" for a month, this month by default. */
const paymentsSummaryInput = z.object({
  month: z.string().regex(MONTH_PATTERN, "Choose a month like 2026-12").optional(),
});

const unbilledInput = z.object({
  upTo: z.iso.date("Choose a day").optional(),
  clientIds: z.array(z.uuid()).max(50).optional(),
});

/** Posts, roster requirements and required shifts are read by every manager role (slice 2.7). */
const POST_READERS = [
  "owner",
  "super_admin",
  "admin",
  "hr",
  "finance",
  "ops_manager",
  "line_manager",
] as const;

export const CAPABILITIES: readonly Capability[] = [
  // -------------------------------------------------------------------------
  // Sign-in and account (identity/actions.ts, password-actions.ts)
  // -------------------------------------------------------------------------
  {
    name: "auth.sign_in_password",
    description: "Signs a manager in with email and password.",
    kind: "write",
    audience: "public",
    roles: [],
    input: signInPasswordSchema,
    changes: "none",
    action: at("identity/actions", "signInWithPassword"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "auth.send_magic_link",
    description: "Emails a sign-in link.",
    kind: "write",
    audience: "public",
    roles: [],
    input: magicLinkSchema,
    changes: "none",
    action: at("identity/actions", "sendMagicLink"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "auth.sign_up",
    description: "Starts an owner account and sends the email link that confirms it.",
    kind: "write",
    audience: "public",
    roles: [],
    input: signUpSchema,
    changes: "none",
    action: at("identity/actions", "signUp"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "auth.sign_out",
    description: "Signs the manager out.",
    kind: "write",
    audience: "manager",
    roles: MANAGER_ROLES,
    input: null,
    changes: "none",
    action: at("identity/actions", "signOut"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "session.switch_company",
    description: "Makes another of the manager's companies the active one.",
    kind: "write",
    audience: "manager",
    roles: MANAGER_ROLES,
    input: switchOrganisationSchema,
    changes: "none",
    action: at("identity/actions", "switchOrganisation"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "account.set_password",
    description: "Chooses a password after an email link, and for a new owner names the company.",
    kind: "write",
    audience: "public",
    roles: [],
    input: newPasswordSchema,
    changes: "many",
    action: at("identity/password-actions", "setPasswordAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "account.send_set_password_link",
    description: "Signs out and emails a link to choose a password.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "none",
    action: at("identity/password-actions", "sendSetPasswordLinkAction"),
    agent: false,
    agentNote: AUTH,
  },
  // Slice GS.1: Sign in with Google and Settings > Your account. Never Lira (owner decision 4).
  {
    name: "account.create_company_with_google",
    description: "After a Google sign-up, names the new owner's company.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "many",
    action: at("identity/google-actions", "createCompanyWithGoogleAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "account.unlink_google",
    description: "Unlinks every Google identity from the signed-in login, while a password stays.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "one",
    action: at("identity/google-actions", "unlinkGoogleAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "account.reenable_google",
    description: "Turns Google sign-in back on after a block, with the password typed again.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "one",
    action: at("identity/google-actions", "reenableGoogleAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "two_step.sign_in_code",
    description: "Checks the two-step code after a sign-in.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "one",
    action: at("identity/two-step-actions", "signInCodeAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "two_step.email_code",
    description: "Emails the person a code, or checks it, before two-step sign-in is switched on.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "one",
    action: at("identity/two-step-actions", "emailCodeAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "two_step.start_device",
    description: "Starts setting up a phone app for the login's own two-step sign-in.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "one",
    action: at("identity/two-step-actions", "startDeviceAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "two_step.finish_device",
    description: "Checks a new phone app's first code and turns two-step sign-in on.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "one",
    action: at("identity/two-step-actions", "finishDeviceAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "two_step.not_my_phone",
    description: "Removes a phone app the person didn't add, before two-step sign-in is on.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "one",
    action: at("identity/two-step-actions", "notMyPhoneAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "two_step.turn_on",
    description: "Turns two-step sign-in on with a phone app the login already has.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "one",
    action: at("identity/two-step-actions", "turnOnTwoStepAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "two_step.turn_off",
    description: "Turns the login's own two-step sign-in off, with a code.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "one",
    action: at("identity/two-step-actions", "turnOffTwoStepAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "two_step.remove_device",
    description: "Removes one of the login's own phone apps, with a code.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "one",
    action: at("identity/two-step-actions", "removeDeviceAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "two_step.set_rule",
    description: "Sets which managers must use two-step sign-in (owners only).",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "one",
    action: at("identity/two-step-actions", "setTwoStepRuleAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "two_step.reset",
    description:
      "Takes two-step sign-in off for a manager who lost their phone (owners and super admins).",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "one",
    action: at("identity/two-step-actions", "resetTwoStepAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "two_step.asks_again",
    description: "Says whether a password step also needs a code.",
    kind: "read",
    audience: "public",
    roles: [],
    input: null,
    changes: "none",
    action: at("identity/two-step-actions", "owesCodeAgainAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "two_step.answer_reset_link",
    description: "Confirms or stops a reset from an emailed link, signed out.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "one",
    action: at("identity/two-step-reset-actions", "resetLinkAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "account.send_password_setup_link",
    description: "Emails a Google-only login a link to choose its first password.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "none",
    action: at("identity/google-actions", "sendPasswordSetupLinkAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "account.change_password",
    description: "Changes the signed-in login's password, with the current one.",
    kind: "write",
    audience: "public",
    roles: [],
    input: newPasswordSchema,
    changes: "one",
    action: at("identity/google-actions", "changePasswordAction"),
    agent: false,
    agentNote: AUTH,
  },

  // -------------------------------------------------------------------------
  // Company setup and settings (identity/company-actions.ts)
  // -------------------------------------------------------------------------
  {
    name: "company.save_plan",
    description: "Chooses the company's plan and expected headcount.",
    kind: "write",
    audience: "manager",
    ...fromSpec(savePlanSpec),
    changes: "one",
    action: at("identity/company-actions", "savePlan"),
    agent: false,
    agentNote: "Plan and billing choices stay with the owner.",
  },
  {
    name: "company.save_business",
    description:
      "Saves the company's business details: what it does, names, RC number, TIN, address, pay days.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveBusinessSpec),
    changes: "one",
    action: at("identity/company-actions", "saveBusiness"),
    // Role parity owner and admin: a card for the details only (src/server/lira/owner-cards.ts).
    preview: previewSaveBusiness,
    agent: true,
  },
  {
    name: "company.save_invoices",
    description:
      "Saves the invoice email, where invoice numbers start, payment terms, VAT registration and emailing receipts.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveInvoicesSpec),
    changes: "one",
    action: at("identity/company-actions", "saveInvoices"),
    // Role parity owner and admin: a card for payment terms and the first number only.
    preview: previewSaveInvoices,
    agent: true,
  },
  {
    name: "company.set_modules",
    description:
      "Switches Shifts, People and Payroll on or off for the company. Turning one off hides its pages and deletes nothing.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setModulesSpec),
    changes: "one",
    action: at("identity/company-actions", "saveModules"),
    preview: previewSetModules,
    agent: true,
  },
  // Slice 12.0 (docs/PHASE_12.md "What 12.0 built")
  {
    name: "company.set_sections",
    description:
      "Switches Clients and billing, and Projects, on or off for the company. Nothing is deleted.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setSectionsSpec),
    changes: "one",
    action: at("identity/company-actions", "saveSections"),
    agent: false,
    agentNote: "Switching a whole part of the company's app off stays on the screen.",
  },
  // Phase 12 wave 2 (docs/PHASE_12_WAVE_2.md "What 2.1 built")
  {
    name: "company.set_staff_part",
    description:
      "Turns one part of the staff file (Documents, Letters, Checklists, Equipment) on or off for the company.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setStaffPartSpec),
    changes: "one",
    action: at("identity/staff-parts-actions", "setStaffPartAction"),
    agent: false,
    agentNote: "Switching a whole part of the company's app on or off stays on the screen.",
  },
  // Slice 4.5: ready-made reminders.
  {
    name: "company.set_reminder",
    description: "Turns one ready-made reminder on or off for the company.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setReminderSpec),
    changes: "one",
    action: at("identity/reminder-actions", "setReminderAction"),
    agent: false,
    agentNote: "Switching a reminder on or off stays on the screen.",
  },
  {
    name: "company.billing_waiting",
    description:
      "Counts what still waits in Clients and billing (work, drafts, credits, proofs) before it is switched off.",
    kind: "read",
    audience: "manager",
    ...fromSpec(waitingBeforeSwitchOffSpec),
    changes: "none",
    action: at("identity/company-actions", "readBillingWaiting"),
    agent: false,
    agentNote: "Part of switching Clients and billing off, which stays on the screen.",
  },
  // Lira stage 1 (docs/LIRA_STAGE_1.md, lira/actions.ts)
  {
    name: "company.set_lira",
    description: "Turns Lira, the ops assistant, on or off for the company (owner only).",
    kind: "write",
    audience: "manager",
    ...fromSpec(setLiraSpec),
    changes: "one",
    action: at("lira/actions", "setCompanyLiraAction"),
    agent: false,
    agentNote: "Turning Lira on or off stays with the owner.",
  },
  // Slice 9.6 (docs/PHASE_9.md "What 9.6 built"): worker Lira's own switch, refused until the
  // Worker Privacy Notice is approved and the AI service's agreement is confirmed.
  {
    name: "company.set_worker_lira",
    description:
      "Turns Lira for workers on or off for the company and sets its daily question pool (owner only).",
    kind: "write",
    audience: "manager",
    ...fromSpec(setWorkerLiraSpec),
    changes: "one",
    action: at("lira/worker/settings-actions", "setWorkerLiraAction"),
    agent: false,
    agentNote: "Turning Lira for workers on or off stays with the owner, on screen.",
  },
  {
    name: "lira.ask",
    description: "Asks Lira a question; it answers from the read capabilities and stores no text.",
    kind: "write",
    audience: "manager",
    ...fromSpec(makeAskLiraSpec()),
    changes: "one",
    action: at("lira/actions", "askLiraAction"),
    agent: false,
    agentNote: "The panel's own question box: Lira never calls itself.",
  },

  // -------------------------------------------------------------------------
  // Lira's composite reads (lira/reads, slice L2.3; docs/LIRA.md decisions 7 to 10, 20, 22, 27).
  // Each section reuses an existing read only when the person's role can run it and its part is
  // on (lira/reads/context.ts). Counts, totals and links; money from the reused reads only.
  // -------------------------------------------------------------------------
  {
    name: "lira.brief",
    description:
      "The daily 'what needs me' brief: counts and links for each part of the app the person can see.",
    kind: "read",
    audience: "manager",
    roles: MANAGER_ROLES,
    input: null,
    changes: "none",
    action: null,
    read: (ctx) => liraBrief(ctx),
    agent: true,
  },
  {
    name: "setup.progress",
    description:
      "Setup checklist progress and the next step. Use for 'what should I do next?' or 'am I ready to bill or run payroll?'.",
    kind: "read",
    audience: "manager",
    roles: MANAGER_ROLES,
    input: null,
    changes: "none",
    action: null,
    read: (ctx) => setupProgressRead(ctx),
    agent: true,
  },
  {
    name: "help.search",
    description:
      "Finds help pages. Use for 'how do I ...' or 'where do I set up ...' questions, then point to the page.",
    kind: "read",
    audience: "manager",
    roles: MANAGER_ROLES,
    input: helpSearchInput,
    changes: "none",
    action: null,
    read: (ctx, input) => helpSearchRead(ctx, helpSearchInput.parse(input ?? {})),
    agent: true,
  },
  {
    name: "lira.approvals_waiting",
    description:
      "Counts what waits for this person's decision: timesheets, leave, pay runs, bank, staff ID and owner changes.",
    kind: "read",
    audience: "manager",
    roles: MANAGER_ROLES,
    input: null,
    changes: "none",
    action: null,
    read: (ctx) => approvalsWaiting(ctx),
    agent: true,
  },
  {
    name: "billing.cash_pipeline",
    description:
      "Where cash is stuck: work ready to bill, drafts, unpaid invoices by age, matches waiting, and what came in a month.",
    kind: "read",
    audience: "manager",
    roles: CASH_PIPELINE_READERS,
    input: cashPipelineInput,
    changes: "none",
    action: null,
    read: (ctx, input) => cashPipeline(ctx, cashPipelineInput.parse(input ?? {})),
    agent: true,
  },
  {
    name: "billing.readiness",
    description:
      "Yes or no for a first invoice: TIN, bank account in force, client billing contacts, VAT, accountant's confirmation.",
    kind: "read",
    audience: "manager",
    roles: BILLING_SETTINGS_READERS,
    input: null,
    changes: "none",
    action: null,
    read: (ctx) => billingReadiness(ctx),
    agent: true,
  },
  {
    name: "invoices.readiness",
    description:
      "Per client, what stops the next invoice draft: no billing contact, no rate, dates, timesheet days held out.",
    kind: "read",
    audience: "manager",
    roles: UNBILLED_READERS,
    input: null,
    changes: "none",
    action: null,
    read: (ctx) => invoicesReadiness(ctx),
    agent: true,
  },
  {
    name: "collections.call_list",
    description:
      "Clients to chase, by what they owe overdue and how late, with the oldest invoice. No contact details.",
    kind: "read",
    audience: "manager",
    roles: AGEING_READERS,
    input: null,
    changes: "none",
    action: null,
    read: (ctx) => collectionsCallList(ctx),
    agent: true,
  },
  {
    name: "coverage.vs_contract",
    description:
      "People the contracts' posts require against people on the rota, by site and day, for a week (this week by default).",
    kind: "read",
    audience: "manager",
    roles: ROSTER_EDITORS,
    input: coverageInput,
    changes: "none",
    action: null,
    read: (ctx, input) => coverageVsContract(ctx, coverageInput.parse(input ?? {})),
    agent: true,
  },
  // -------------------------------------------------------------------------
  // Lira's L2.10 reads (lira/reads; docs/LIRA.md "L2.10 More reads", decisions 12, 13, 24, 26,
  // 32). Reads only, with the person's own client under RLS; money from tested functions.
  // -------------------------------------------------------------------------
  {
    name: "contracts.ending_soon",
    description:
      "Live contracts whose last day is in the next N days (default 60, at most 180), soonest first, with days left.",
    kind: "read",
    audience: "manager",
    roles: CONTRACT_READERS,
    input: endingSoonInput,
    changes: "none",
    action: null,
    read: (ctx, input) => contractsEndingRead(ctx, endingSoonInput.parse(input ?? {})),
    agent: true,
  },
  {
    name: "clients.health",
    description:
      "One client's health: coverage this week, disputed days and credit notes (30 days), overdue, next contract end.",
    kind: "read",
    audience: "manager",
    roles: CLIENT_READERS,
    input: clientHealthInput,
    changes: "none",
    action: null,
    read: (ctx, input) => clientHealth(ctx, clientHealthInput.parse(input ?? {})),
    agent: true,
  },
  // L2.12 (decisions 31 and 41): download links, never the files themselves. The link is taken
  // out of the result before the model sees it and shown as a Download button.
  {
    name: "reports.service_report_link",
    description:
      "A download link for one client's monthly service report PDF (coverage, attendance, patrols, billing). Never emailed.",
    kind: "read",
    audience: "manager",
    roles: SERVICE_REPORT_MAKERS,
    input: serviceReportLinkInput,
    changes: "none",
    action: null,
    read: (ctx, input) => serviceReportLink(ctx, serviceReportLinkInput.parse(input ?? {})),
    agent: true,
  },
  {
    name: "reports.accountant_pack_link",
    description:
      "A download link for the year's accountant pack ZIP (sales, payments, VAT by month, payroll). Never emailed.",
    kind: "read",
    audience: "manager",
    roles: ACCOUNTANT_PACK_MAKERS,
    input: accountantPackLinkInput,
    changes: "none",
    action: null,
    read: (ctx, input) => accountantPackLink(ctx, accountantPackLinkInput.parse(input ?? {})),
    agent: true,
  },
  {
    name: "billing.overtime_leak",
    description:
      "Overtime paid to workers but not billed to clients, by site and month, with why, in minutes and naira.",
    kind: "read",
    audience: "manager",
    roles: UNBILLED_READERS,
    input: overtimeLeakInput,
    changes: "none",
    action: null,
    read: (ctx, input) => billingOvertimeLeak(ctx, overtimeLeakInput.parse(input ?? {})),
    agent: true,
  },
  {
    name: "wht.summary",
    description:
      "WHT clients deducted and still owe a WHT credit note for, by client, the longest waiting first.",
    kind: "read",
    audience: "manager",
    roles: CREDIT_READERS,
    input: null,
    changes: "none",
    action: null,
    read: (ctx) => whtSummaryRead(ctx),
    agent: true,
  },
  {
    name: "payments.short_explain",
    description:
      "Why an invoice (or a client's invoices) was paid short: paid, WHT kept, VAT withheld, credited, outstanding.",
    kind: "read",
    audience: "manager",
    roles: CREDIT_READERS,
    input: shortExplainInput,
    changes: "none",
    action: null,
    read: (ctx, input) => paymentsShortExplain(ctx, shortExplainInput.parse(input ?? {})),
    agent: true,
  },
  {
    name: "work.unlogged",
    description:
      "Work done, not logged: per-job clock-in days with no recorded job, and visit days pending over 3 days.",
    kind: "read",
    audience: "manager",
    roles: UNLOGGED_READERS,
    input: unloggedInput,
    changes: "none",
    action: null,
    read: (ctx, input) => workUnloggedRead(ctx, unloggedInput.parse(input ?? {})),
    agent: true,
  },
  // Lira stage 2, slice L2.2 (docs/LIRA.md "How a card works")
  {
    name: "lira.confirm_card",
    description:
      "Confirms one of Lira's cards: runs the card's stored change once, as the person, through the screen's own action.",
    kind: "write",
    audience: "manager",
    roles: MANAGER_ROLES,
    input: confirmLiraCardSchema,
    changes: "one",
    action: at("lira/actions", "confirmLiraCardAction"),
    agent: false,
    agentNote: "Only the person's click on the card confirms it: Lira never confirms its own card.",
  },
  {
    name: "setup.continue_from_clients",
    description:
      "Moves company setup on from the clients step (to Employees, or finishes setup for a services business).",
    kind: "write",
    audience: "manager",
    ...fromSpec(advanceSetupSpec),
    changes: "one",
    action: at("identity/company-actions", "continueFromClients"),
    agent: false,
    agentNote: "Setup progress is the owner's own click.",
  },
  {
    name: "setup.finish",
    description: "Marks company setup complete.",
    kind: "write",
    audience: "manager",
    ...fromSpec(completeSetupSpec),
    changes: "one",
    action: at("identity/company-actions", "finishSetup"),
    agent: false,
    agentNote: "Setup progress is the owner's own click.",
  },
  {
    name: "setup.save_answers",
    description:
      "Saves the first-day setup answers, switches on the parts of the app they need and finishes setup.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveSetupAnswersSpec),
    changes: "one",
    action: at("setup/actions", "saveSetupAnswers"),
    agent: false,
    agentNote:
      "The first-day questions are the owner's own answers on the setup screen, never a Lira card (slice 11.5).",
  },
  {
    name: "setup.dismiss_checklist",
    description: "Hides the setup checklist on this person's Home for good.",
    kind: "write",
    audience: "manager",
    ...fromSpec(dismissSetupChecklistSpec),
    changes: "one",
    action: at("setup/actions", "dismissSetupChecklist"),
    agent: false,
    agentNote: "Hiding one's own checklist is the person's own click (slice 11.5).",
  },
  {
    name: "account.set_daily_email",
    description: "Switches the signed-in manager's own morning email on or off.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setDailyEmailSpec),
    changes: "one",
    action: at("home/email-preference-actions", "setDailyEmailAction"),
    agent: false,
    agentNote:
      "An email setting is the person's own click on Settings > Your account (slice 11.14).",
  },
  {
    name: "setup.dismiss_bill_checklist",
    description: "Hides the Get ready to bill checklist on this person's Home for good.",
    kind: "write",
    audience: "manager",
    ...fromSpec(dismissBillChecklistSpec),
    changes: "one",
    action: at("setup/actions", "dismissBillChecklist"),
    agent: false,
    agentNote: "Hiding one's own checklist is the person's own click (slice 11.7).",
  },
  {
    name: "setup.dismiss_payroll_checklist",
    description: "Hides the Get ready for payroll checklist on this person's Home for good.",
    kind: "write",
    audience: "manager",
    ...fromSpec(dismissPayrollChecklistSpec),
    changes: "one",
    action: at("setup/actions", "dismissPayrollChecklist"),
    agent: false,
    agentNote: "Hiding one's own checklist is the person's own click (slice 11.7).",
  },
  {
    name: "company.upload_logo",
    description: "Uploads the company logo for payslips, invoices and the app.",
    kind: "write",
    audience: "manager",
    ...fromSpec(uploadLogoSpec),
    changes: "one",
    action: at("identity/company-actions", "uploadLogo"),
    agent: false,
    agentNote: "Takes a file upload.",
  },

  {
    name: "company.save_attendance",
    description:
      "Sets how many minutes late a clock-in may be, and when a missing one is a no-show.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveAttendanceSpec),
    changes: "one",
    action: at("identity/attendance-actions", "saveAttendance"),
    // Role parity owner and admin: a card showing the effect on pay, billing and timesheets.
    preview: previewSaveAttendance,
    agent: true,
  },
  {
    // Slice 11.12: the screen's two presses (preview the effect on the last released payroll,
    // then the same save). Lira keeps `company.save_attendance` and its own card.
    name: "company.save_attendance_screen",
    description:
      "The Attendance form in two presses: the effect on the last released payroll, then the save.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveAttendanceSpec),
    changes: "one",
    action: at("identity/attendance-actions", "saveAttendanceStep"),
    agent: false,
    agentNote:
      "The screen's own two-press form; Lira's card is company.save_attendance, with its own preview.",
  },
  // Role parity owner and admin: what Settings > Company details and Settings > Team show, read for Lira.
  {
    name: "company.profile",
    description:
      "Reads Settings > Company details: names, industry, parts on, pay calendar, invoicing and attendance; no phone or email.",
    kind: "read",
    audience: "manager",
    roles: ["owner", "super_admin", "admin"],
    input: null,
    changes: "none",
    action: null,
    read: (ctx) => companyProfile(ctx),
    agent: true,
  },
  {
    name: "company.managers",
    description:
      "Lists the company's managers by name and role, and invites waiting by role; never an email.",
    kind: "read",
    audience: "manager",
    roles: ["owner", "super_admin", "admin"],
    input: null,
    changes: "none",
    action: null,
    read: (ctx) => teamAccess(ctx),
    agent: true,
  },
  {
    name: "company.attendance_settings",
    description: "Reads the late grace period and the no-show time, in minutes.",
    kind: "read",
    audience: "manager",
    roles: ["owner", "super_admin", "admin", "hr", "finance", "ops_manager", "line_manager"],
    input: null,
    changes: "none",
    action: null,
    read: ({ organisationId }) => loadAttendanceSettings(organisationId),
    agent: true,
  },

  // -------------------------------------------------------------------------
  // Team and owners (identity/team-actions.ts)
  // -------------------------------------------------------------------------
  {
    name: "team.invite",
    description: "Invites a manager to the company by email with one role.",
    kind: "write",
    audience: "manager",
    ...fromSpec(inviteSpec),
    changes: "one",
    action: at("identity/team-actions", "inviteManagerAction"),
    agent: false,
    agentNote: "Grants access to the company: kept to people.",
  },
  {
    name: "owners.request_change",
    description:
      "Asks to add, remove or demote an owner; waits for another owner when there are two.",
    kind: "write",
    audience: "manager",
    ...fromSpec(requestOwnerChangeSpec),
    changes: "many",
    action: at("identity/team-actions", "requestOwnerChangeAction"),
    agent: false,
    agentNote: "Ownership changes are kept to people.",
  },
  {
    name: "owners.decide_change",
    description: "Approves or refuses another owner's request to change the owners.",
    kind: "write",
    audience: "manager",
    ...fromSpec(decideOwnerChangeSpec),
    changes: "many",
    action: at("identity/team-actions", "decideOwnerChangeAction"),
    agent: false,
    agentNote: SECOND_APPROVER,
  },
  {
    name: "team.resend_invite",
    description: "Sends a pending manager invite again with a new link.",
    kind: "write",
    audience: "manager",
    ...fromSpec(resendSpec),
    changes: "one",
    action: at("identity/team-actions", "resendInviteAction"),
    agent: false,
    agentNote: "Grants access to the company: kept to people.",
  },
  {
    name: "team.cancel_invite",
    description: "Cancels a pending manager invite.",
    kind: "write",
    audience: "manager",
    ...fromSpec(cancelSpec),
    changes: "one",
    action: at("identity/team-actions", "cancelInviteAction"),
    // Role parity owner and admin (Claude default, 3 Dec 2026): an invite is found only by its
    // email, which Lira never takes, and access changes are kept to people (decision 1).
    agent: false,
    agentNote:
      "Changes who can get into the company, and an invite is found only by its email: kept to people on Settings > Team.",
  },
  {
    name: "team.change_role",
    description: "Changes a manager's role in the company.",
    kind: "write",
    audience: "manager",
    ...fromSpec(changeRoleSpec),
    changes: "one",
    action: at("identity/team-actions", "changeRoleAction"),
    agent: false,
    agentNote: "Changes access to the company: kept to people.",
  },
  {
    name: "team.create_custom_role",
    description: "Creates one of the company's own roles from the role packs (at most 20).",
    kind: "write",
    audience: "manager",
    ...fromSpec(createCustomRoleSpec),
    changes: "one",
    action: at("identity/team-actions", "createCustomRoleAction"),
    agent: false,
    agentNote:
      "Decides what people can do in the company: kept to owners and super admins, never Lira.",
  },
  {
    name: "team.update_custom_role",
    description: "Renames a custom role or changes its packs; everyone who holds it changes too.",
    kind: "write",
    audience: "manager",
    ...fromSpec(updateCustomRoleSpec),
    changes: "one",
    action: at("identity/team-actions", "updateCustomRoleAction"),
    agent: false,
    agentNote:
      "Changes access for everyone holding the role: kept to owners and super admins, never Lira.",
  },
  {
    name: "team.archive_custom_role",
    description: "Archives a custom role nobody holds and cancels its pending invites.",
    kind: "write",
    audience: "manager",
    ...fromSpec(archiveCustomRoleSpec),
    changes: "one",
    action: at("identity/team-actions", "archiveCustomRoleAction"),
    agent: false,
    agentNote: "Changes the company's roles: kept to owners and super admins, never Lira.",
  },
  {
    name: "team.remove_member",
    description: "Removes a manager from the company.",
    kind: "write",
    audience: "manager",
    ...fromSpec(removeSpec),
    changes: "one",
    action: at("identity/team-actions", "removeMemberAction"),
    agent: false,
    agentNote: "Changes access to the company: kept to people.",
  },
  {
    name: "team.confirm_payroll_approver",
    description:
      "Confirms Finance access a super admin gave, so that person can approve and release payroll.",
    kind: "write",
    audience: "manager",
    ...fromSpec(confirmPayrollApproverSpec),
    changes: "one",
    action: at("identity/team-actions", "confirmPayrollApproverAction"),
    agent: false,
    agentNote: "An owner's own check on payroll access: kept to people, never Lira.",
  },
  {
    name: "team.accept_invite",
    description: "Accepts a manager invite from its link, setting a name and password if new.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "many",
    action: at("identity/team-actions", "acceptTeamInviteAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "team.sign_up_for_invite",
    description: "Emails a sign-in link to the address an invite was sent to.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "none",
    action: at("identity/team-actions", "signUpForInviteAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "team.sign_out_for_invite",
    description: "Signs out so an invite can be accepted with another account.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "none",
    action: at("identity/team-actions", "signOutForInviteAction"),
    agent: false,
    agentNote: AUTH,
  },

  // -------------------------------------------------------------------------
  // Worker app sign-in (identity/worker-actions.ts)
  // -------------------------------------------------------------------------
  {
    name: "worker.sign_in",
    description: "Signs a worker in with company code, staff ID and PIN.",
    kind: "write",
    audience: "public",
    roles: [],
    input: workerSignInSchema,
    changes: "many",
    action: at("identity/worker-actions", "signInWorker"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "worker.accept_invite",
    description: "Sets a worker's PIN from an invite and signs them in.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "many",
    action: at("identity/worker-actions", "acceptWorkerInvite"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "worker.sign_out",
    description: "Signs the worker out of the worker app.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: null,
    changes: "none",
    action: at("identity/worker-actions", "signOutWorker"),
    agent: false,
    agentNote: AUTH,
  },

  // -------------------------------------------------------------------------
  // Worker invites (identity/worker-invite-actions.ts)
  // -------------------------------------------------------------------------
  {
    name: "people.email_invites",
    description: "Emails worker app invites to the chosen employees who have an email.",
    kind: "write",
    audience: "manager",
    ...fromSpec(createInvitesSpec),
    changes: "many",
    action: at("identity/worker-invite-actions", "emailWorkerInvites"),
    agent: false,
    agentNote: NO_PREVIEW,
  },
  {
    name: "people.print_invites",
    description: "Makes a printable sheet of worker app invites for the chosen employees.",
    kind: "write",
    audience: "manager",
    ...fromSpec(createInvitesSpec),
    changes: "many",
    action: at("identity/worker-invite-actions", "createInviteSheet"),
    agent: false,
    agentNote: NO_PREVIEW,
  },
  // Bulk resend and cancel (identity/worker-invite-bulk-actions.ts, slice U.2)
  {
    name: "people.bulk_invites",
    description:
      "Resends or cancels the invites of up to 500 chosen workers; resends follow the email caps and the rest are skipped.",
    kind: "write",
    audience: "manager",
    ...fromSpec(inviteBulkSpec),
    changes: "many",
    action: at("identity/worker-invite-bulk-actions", "inviteBulkAction"),
    preview: previewInviteBulk,
    // docs/LIRA.md stage 2 decision 18 (slice L2.6): Lira's card resends only, to the
    // workers who haven't joined, managers excepted; cancelling stays on the screen.
    agent: true,
  },
  {
    name: "people.preview_bulk_invites",
    description:
      "Lists which chosen workers' invites a bulk resend or cancel would change, and who is skipped and why.",
    kind: "read",
    audience: "manager",
    ...fromSpec(previewInviteBulkSpec),
    changes: "none",
    action: at("identity/worker-invite-bulk-actions", "previewInviteBulkAction"),
    agent: false,
    agentNote: BULK_LIST,
  },

  // -------------------------------------------------------------------------
  // People (people/actions.ts)
  // -------------------------------------------------------------------------
  {
    name: "people.create_worker",
    description: "Adds an employee with their first pay rate; bank details wait for approval.",
    kind: "money",
    audience: "manager",
    ...fromSpec(createWorkerSpec),
    changes: "many",
    action: at("people/actions", "createWorkerAction"),
    agent: false,
    agentNote: PERSONAL,
  },
  {
    name: "people.update_worker",
    description: "Changes an employee's details, job and mapping.",
    kind: "write",
    audience: "manager",
    ...fromSpec(updateWorkerSpec),
    changes: "one",
    action: at("people/actions", "updateWorkerAction"),
    preview: previewUpdateWorker,
    // Role parity HR (owner decision 4, 3 Dec 2026): a card with ordinary fields only (name, job
    // title, employment type, start date); contact details and personal numbers stay on screen.
    agent: true,
  },
  {
    name: "people.lira_add_worker",
    description:
      "Adds an employee with ordinary details only: name, job title, type, start date, department, line manager.",
    kind: "write",
    audience: "manager",
    ...fromSpec(liraAddWorkerSpec),
    changes: "one",
    action: at("lira/hr-actions", "liraAddWorkerAction"),
    preview: previewLiraAddWorker,
    // Role parity HR (owner decision 4, 3 Dec 2026): Lira adds employees with ordinary fields
    // only; no pay rate, so a write (people.create_worker, which takes pay and personal data,
    // stays screen-only).
    agent: true,
  },
  {
    name: "people.change_pay",
    description: "Adds a dated pay rate from a chosen day; the current one closes the day before.",
    kind: "money",
    audience: "manager",
    ...fromSpec(addPayRateSpec),
    changes: "many",
    action: at("people/actions", "changePayAction"),
    agent: false,
    agentNote: NO_PREVIEW,
  },
  {
    name: "people.cancel_pay_rate",
    description: "Cancels a pay rate that hasn't started and reopens the one before it.",
    kind: "money",
    audience: "manager",
    ...fromSpec(cancelPayRateSpec),
    changes: "many",
    action: at("people/actions", "cancelPayRateAction"),
    agent: false,
    agentNote: NO_PREVIEW,
  },
  {
    name: "people.end_employment",
    description:
      "Ends employment on a last working day, with the reason, preset A notice and final-pay due date.",
    kind: "write",
    audience: "manager",
    ...fromSpec(endEmploymentWithNoticeSpec),
    changes: "many",
    action: at("people/actions", "endEmploymentAction"),
    preview: previewOffboard,
    // Slice L2.14 (owner, 3 Dec 2026, decision 19 and preset A): a card the person confirms. The
    // final-pay run is a second card (payroll.create_off_cycle_run, final pay only).
    agent: true,
  },
  {
    name: "people.reveal_personal_data",
    description: "Shows one personal data field of an employee in full, and audits it.",
    kind: "read",
    audience: "manager",
    roles: ["owner", "super_admin", "hr", "finance"],
    input: null,
    changes: "none",
    action: at("people/actions", "revealWorkerPii"),
    agent: false,
    agentNote: REVEAL,
  },
  {
    name: "departments.create",
    description: "Adds a department, with its head if one is chosen.",
    kind: "write",
    audience: "manager",
    ...fromSpec(createDepartmentSpec),
    changes: "one",
    action: at("people/actions", "createDepartmentAction"),
    preview: previewCreateDepartment,
    // Role parity HR (owner, 3 Dec 2026; docs/LIRA.md "What role parity HR built"): a card.
    agent: true,
  },
  {
    name: "departments.update",
    description: "Renames a department or changes its head.",
    kind: "write",
    audience: "manager",
    ...fromSpec(updateDepartmentSpec),
    changes: "one",
    action: at("people/actions", "updateDepartmentAction"),
    preview: previewUpdateDepartment,
    // Role parity HR (owner, 3 Dec 2026; docs/LIRA.md "What role parity HR built"): a card.
    agent: true,
  },
  {
    name: "people.save_mapping",
    description: "Sets an employee's department, line manager, sites and projects.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveMappingSpec),
    changes: "many",
    action: at("people/actions", "saveMappingAction"),
    // Slice L2.5, owner decision 2: a Lira card from this preview.
    preview: previewSaveMapping,
    agent: true,
  },

  // -------------------------------------------------------------------------
  // People bulk actions (people/bulk-actions.ts, slice U.1)
  // -------------------------------------------------------------------------
  {
    name: "people.bulk_end_employment",
    description:
      "Ends employment for up to 200 selected employees on one date with one reason, all or nothing.",
    kind: "write",
    audience: "manager",
    ...fromSpec(bulkEndEmploymentSpec),
    changes: "many",
    action: at("people/bulk-actions", "bulkEndEmploymentAction"),
    preview: previewBulkEnd,
    agent: false,
    agentNote: BULK_PEOPLE,
  },
  {
    name: "people.preview_bulk_end",
    description:
      "Lists, per selected employee, the future shifts and leave left after a last working day.",
    kind: "read",
    audience: "manager",
    ...fromSpec(previewBulkEndSpec),
    changes: "none",
    action: at("people/bulk-actions", "previewBulkEndEmploymentAction"),
    agent: false,
    agentNote: BULK_PEOPLE,
  },
  {
    name: "people.bulk_set_line_manager",
    description: "Sets one line manager for the selected employees, all or nothing.",
    kind: "write",
    audience: "manager",
    ...fromSpec(bulkLineManagerSpec),
    changes: "many",
    action: at("people/bulk-actions", "bulkSetLineManagerAction"),
    preview: previewBulkLineManager,
    // Slice L2.5, owner decision 2: a Lira card from this preview.
    agent: true,
  },
  {
    name: "people.bulk_set_department",
    description: "Moves the selected employees into one department, all or nothing.",
    kind: "write",
    audience: "manager",
    ...fromSpec(bulkDepartmentSpec),
    changes: "many",
    action: at("people/bulk-actions", "bulkSetDepartmentAction"),
    preview: previewBulkDepartment,
    // Slice L2.5, owner decision 2: a Lira card from this preview.
    agent: true,
  },
  {
    name: "people.preview_bulk_reassign",
    description:
      "Lists the selected employees' line manager or department before and after a bulk change.",
    kind: "read",
    audience: "manager",
    ...fromSpec(previewBulkReassignSpec),
    changes: "none",
    action: at("people/bulk-actions", "previewBulkReassignAction"),
    agent: false,
    agentNote: BULK_PEOPLE,
  },

  // Bulk mapping (people/bulk-actions.ts, slice U.3)
  {
    name: "people.bulk_map",
    description:
      "Maps up to 200 selected employees to one site and its projects, replacing or adding, all or nothing.",
    kind: "write",
    audience: "manager",
    ...fromSpec(bulkMapSpec),
    changes: "many",
    action: at("people/bulk-actions", "bulkMapAction"),
    preview: previewBulkMap,
    // Slice L2.5, owner decision 2: a Lira card from this preview.
    agent: true,
  },
  // The preview is a dry run of public.bulk_map_workers: it locks the selected workers' rows and
  // writes assignment and audit rows before rolling them back (security review L4). It must stay
  // `agent: false` and editor-only (owner, admin, hr), like the write it previews.
  {
    name: "people.preview_bulk_map",
    description:
      "Lists each selected employee's site and projects now and after a bulk mapping, and who can't be mapped.",
    kind: "read",
    audience: "manager",
    ...fromSpec(previewBulkMapSpec),
    changes: "none",
    action: at("people/bulk-actions", "previewBulkMapAction"),
    agent: false,
    agentNote: BULK_PEOPLE,
  },

  // -------------------------------------------------------------------------
  // Self-onboarding (people/self-onboarding-actions.ts, self-onboarding-public-actions.ts; U.4)
  // -------------------------------------------------------------------------
  {
    name: "onboarding.invite",
    description:
      "Emails someone a link to fill in their own details, with one fixed role or typed job title.",
    kind: "write",
    audience: "manager",
    ...fromSpec(inviteOnboardingSpec),
    changes: "one",
    action: at("people/self-onboarding-actions", "inviteToOnboardAction"),
    preview: previewInviteOnboarding,
    // docs/LIRA.md stage 2 decision 5 (slice L2.6): phone app invites only (a job title or crew
    // supervisor, slice 12.2), checked by Lira's card when it is made and again at Confirm; manager invites stay with people.
    agent: true,
  },
  {
    name: "onboarding.resend",
    description: "Sends an onboarding invite again with a new link.",
    kind: "write",
    audience: "manager",
    ...fromSpec(resendOnboardingSpec),
    changes: "one",
    action: at("people/self-onboarding-actions", "resendOnboardingInviteAction"),
    preview: previewResendOnboarding,
    // docs/LIRA.md stage 2 decision 18 (slice L2.6): worker-role invites only, as decision 5.
    agent: true,
  },
  {
    name: "onboarding.cancel",
    description: "Cancels an onboarding invite and clears any details sent.",
    kind: "write",
    audience: "manager",
    ...fromSpec(cancelOnboardingSpec),
    changes: "one",
    action: at("people/self-onboarding-actions", "cancelOnboardingInviteAction"),
    preview: previewCancelOnboarding,
    agent: false,
    agentNote: ONBOARDING,
  },
  {
    name: "onboarding.approve",
    description:
      "Approves self-onboarding details: adds the member or employee with the invite's role.",
    kind: "money",
    audience: "manager",
    ...fromSpec(approveOnboardingSpec),
    changes: "many",
    action: at("people/self-onboarding-actions", "approveOnboardingAction"),
    preview: previewApproveOnboarding,
    agent: false,
    agentNote: ONBOARDING,
  },
  {
    name: "onboarding.submit_worker",
    description: "Sends a worker's own details from their onboarding link.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "one",
    action: at("people/self-onboarding-public-actions", "submitWorkerOnboardingAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "onboarding.email_link",
    description: "Emails a sign-in link to the address an onboarding invite was sent to.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "none",
    action: at("people/self-onboarding-public-actions", "emailOnboardingLinkAction"),
    agent: false,
    agentNote: AUTH,
  },
  // -------------------------------------------------------------------------
  // Details links (people/detail-links-actions.ts, detail-links-public-actions.ts; slice 11.11)
  // -------------------------------------------------------------------------
  {
    name: "people.ask_details",
    description: "Asks an employee for some of their details by an emailed or copied link.",
    kind: "write",
    audience: "manager",
    ...fromSpec(createDetailLinkSpec),
    changes: "one",
    action: at("people/detail-links-actions", "askForDetailsAction"),
    agent: false,
    agentNote: DETAIL_LINKS,
  },
  {
    name: "people.cancel_details_link",
    description: "Cancels a details link and clears anything the employee sent.",
    kind: "write",
    audience: "manager",
    ...fromSpec(cancelDetailLinkSpec),
    changes: "one",
    action: at("people/detail-links-actions", "cancelDetailLinkAction"),
    agent: false,
    agentNote: DETAIL_LINKS,
  },
  {
    name: "people.apply_details",
    description:
      "Applies the details an employee sent to their record; the bank waits for approval.",
    kind: "write",
    audience: "manager",
    ...fromSpec(applyDetailsSpec),
    changes: "many",
    action: at("people/detail-links-actions", "applyDetailsAction"),
    agent: false,
    agentNote: DETAIL_LINKS,
  },
  {
    name: "people.check_details_bank",
    description:
      "Checks the account name of the bank account in a details link with the bank network, before it is applied.",
    kind: "read",
    audience: "manager",
    roles: [...DETAIL_LINK_STAFF],
    input: detailLinkIdSchema,
    changes: "none",
    action: at("people/detail-links-actions", "checkDetailsBankAction"),
    agent: false,
    agentNote: DETAIL_LINKS,
  },
  {
    name: "offers.open_by_link",
    description: "Opens a job offer from its emailed link and the address it went to.",
    kind: "read",
    audience: "public",
    roles: [],
    input: null,
    changes: "none",
    action: at("people/offer-public-actions", "openOfferAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "offers.answer_by_link",
    description: "Accepts or declines a job offer from its emailed link.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "one",
    action: at("people/offer-public-actions", "answerOfferAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "people.submit_details",
    description: "Sends an employee's own details from their details link.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "one",
    action: at("people/detail-links-public-actions", "submitWorkerDetailsAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "onboarding.submit_manager",
    description: "Sends an invited manager's own details, choosing a password if new.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "one",
    action: at("people/self-onboarding-public-actions", "submitManagerOnboardingAction"),
    agent: false,
    agentNote: AUTH,
  },
  {
    name: "onboarding.sign_out",
    description: "Signs out so an onboarding invite can be used with another account.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "none",
    action: at("people/self-onboarding-public-actions", "signOutForOnboardingAction"),
    agent: false,
    agentNote: AUTH,
  },

  // -------------------------------------------------------------------------
  // Bank-detail changes (people/bank-change-actions.ts)
  // -------------------------------------------------------------------------
  {
    name: "bank_changes.request",
    description: "Asks to change an employee's bank details; a second person approves.",
    kind: "money",
    audience: "manager",
    ...fromSpec(requestBankChangeSpec),
    changes: "one",
    action: at("people/bank-change-actions", "requestBankChangeAction"),
    agent: false,
    agentNote: PERSONAL,
  },
  {
    name: "bank_changes.decide",
    description: "Approves, refuses or stops a bank-detail change raised by someone else.",
    kind: "money",
    audience: "manager",
    ...fromSpec(decideBankChangeSpec),
    changes: "one",
    action: at("people/bank-change-actions", "decideBankChangeAction"),
    agent: false,
    agentNote: SECOND_APPROVER,
  },
  {
    name: "bank_changes.withdraw",
    description: "Withdraws one's own pending bank-detail change.",
    kind: "money",
    audience: "manager",
    ...fromSpec(withdrawBankChangeSpec),
    changes: "one",
    action: at("people/bank-change-actions", "withdrawBankChangeAction"),
    agent: false,
    agentNote: "Bank details are kept to people.",
  },
  {
    name: "bank_changes.reveal_account",
    description: "Shows the new account number of a bank-detail change in full, and audits it.",
    kind: "read",
    audience: "manager",
    roles: ["owner", "super_admin", "hr", "finance"],
    input: null,
    changes: "none",
    action: at("people/bank-change-actions", "revealBankChangeAccount"),
    agent: false,
    agentNote: REVEAL,
  },
  {
    name: "bank_changes.lookup_account",
    description:
      "Asks the bank network for the account name of a bank and number, for an employee being added or changed.",
    kind: "read",
    audience: "manager",
    roles: [...PEOPLE_EDITORS],
    input: lookupWorkerBankSchema,
    changes: "none",
    action: at("people/bank-change-actions", "lookupWorkerBankAccountAction"),
    agent: false,
    agentNote: LOOKUP,
  },
  {
    name: "people.check_bank_details",
    description:
      "Checks an employee's bank details on file with the bank network and keeps the result on the employee.",
    kind: "write",
    audience: "manager",
    roles: [...PEOPLE_EDITORS],
    input: checkWorkerBankSchema,
    changes: "one",
    action: at("people/bank-change-actions", "checkWorkerBankDetailsAction"),
    agent: false,
    agentNote: LOOKUP,
  },

  // -------------------------------------------------------------------------
  // Company bank account (billing/company-bank-actions.ts, slice 2.3)
  // -------------------------------------------------------------------------
  {
    name: "company_bank.request",
    description:
      "Asks to add or change the account clients pay into; a second person approves, then 72 hours.",
    kind: "write",
    audience: "manager",
    ...fromSpec(requestCompanyBankSpec),
    changes: "one",
    action: at("billing/company-bank-actions", "requestCompanyBankAction"),
    agent: false,
    agentNote: `${PERSONAL} The confirm step uses previewCompanyBankRequest (src/lib/company-bank.ts).`,
  },
  {
    name: "company_bank.decide",
    description:
      "Approves, rejects or stops a company bank account request raised by someone else.",
    kind: "write",
    audience: "manager",
    ...fromSpec(decideCompanyBankSpec),
    changes: "one",
    action: at("billing/company-bank-actions", "decideCompanyBankAction"),
    agent: false,
    agentNote: SECOND_APPROVER,
  },
  {
    name: "company_bank.withdraw",
    description: "Withdraws one's own pending company bank account request.",
    kind: "write",
    audience: "manager",
    ...fromSpec(withdrawCompanyBankSpec),
    changes: "one",
    action: at("billing/company-bank-actions", "withdrawCompanyBankAction"),
    // Role parity Finance (Claude default under the owner's delegation, 3 Dec 2026): company
    // bank account changes stay on the screen in full, withdrawing one's own request included.
    agent: false,
    agentNote:
      "Company bank account requests are made, approved and withdrawn on Settings > Company details by a person; Lira never changes bank details (docs/LIRA.md safety rules).",
  },
  {
    name: "company_bank.confirm_solo",
    description:
      "The only approver confirms their own change alone after signing in again; 7-day hold and a cancel link by email.",
    kind: "write",
    audience: "manager",
    ...fromSpec(confirmSoloCompanyBankSpec),
    changes: "one",
    action: at("billing/company-bank-actions", "confirmSoloCompanyBankAction"),
    agent: false,
    agentNote: SOLO_BANK,
  },
  {
    name: "company_bank.cancel_solo_link",
    description: "Cancels a solo bank account change from the emailed link, without signing in.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "one",
    action: at("billing/solo-bank-cancel-actions", "cancelSoloBankChangeAction"),
    agent: false,
    agentNote: SOLO_BANK,
  },
  {
    name: "company_bank.reveal",
    description: "Shows a company bank account number in full, and audits it.",
    kind: "read",
    audience: "manager",
    roles: [...COMPANY_BANK_REVEALERS],
    input: null,
    changes: "none",
    action: at("billing/company-bank-actions", "revealCompanyBankAccount"),
    agent: false,
    agentNote: REVEAL,
  },
  {
    name: "company_bank.lookup_account",
    description:
      "Asks the bank network for the account name of a bank and number, and compares it with the company's names.",
    kind: "read",
    audience: "manager",
    roles: [...COMPANY_BANK_REQUESTERS],
    input: lookupBankAccountSchema,
    changes: "none",
    action: at("billing/company-bank-actions", "lookupCompanyBankAccountAction"),
    agent: false,
    agentNote: LOOKUP,
  },

  // Slice 9.5: verifying the company's bank account. On screen only (the database refuses the
  // Lira channel, MLBV5): documents are a person's to send and another person's to check.
  {
    name: "bank_verification.start_upload",
    description: "Starts the upload of one document to verify the company's bank account.",
    kind: "write",
    audience: "manager",
    ...fromSpec(startVerificationUploadSpec),
    changes: "one",
    action: at("billing/bank-verification-actions", "startVerificationUploadAction"),
    agent: false,
    agentNote: BANK_VERIFICATION,
  },
  {
    name: "bank_verification.submit",
    description:
      "Sends the business's documents to verify the company's bank account; the bank's name is checked.",
    kind: "write",
    audience: "manager",
    ...fromSpec(submitVerificationSpec),
    changes: "one",
    action: at("billing/bank-verification-actions", "submitVerificationAction"),
    agent: false,
    agentNote: BANK_VERIFICATION,
  },
  {
    name: "bank_verification.decide",
    description:
      "Approves or rejects the documents someone else sent to verify the company's bank account.",
    kind: "write",
    audience: "manager",
    ...fromSpec(decideVerificationSpec),
    changes: "one",
    action: at("billing/bank-verification-actions", "decideVerificationAction"),
    agent: false,
    agentNote: SECOND_APPROVER,
  },
  {
    name: "bank_verification.withdraw",
    description: "Withdraws one's own bank account documents while they wait.",
    kind: "write",
    audience: "manager",
    ...fromSpec(withdrawVerificationSpec),
    changes: "one",
    action: at("billing/bank-verification-actions", "withdrawVerificationAction"),
    agent: false,
    agentNote: BANK_VERIFICATION,
  },
  {
    name: "bank_verification.confirm_solo",
    description:
      "The only possible approver confirms their own documents alone, signed in again; 7-day hold, emailed cancel link.",
    kind: "write",
    audience: "manager",
    ...fromSpec(confirmSoloVerificationSpec),
    changes: "one",
    action: at("billing/bank-verification-actions", "confirmSoloVerificationAction"),
    agent: false,
    agentNote: SOLO_BANK,
  },
  {
    name: "bank_verification.cancel_solo_link",
    description: "Cancels a bank account verification confirmed alone, from the emailed link.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "one",
    action: at("billing/bank-verification-cancel-actions", "cancelBankVerificationAction"),
    agent: false,
    agentNote: SOLO_BANK,
  },
  {
    name: "bank_verification.open_document",
    description: "Opens one bank account verification document, and audits it.",
    kind: "read",
    audience: "manager",
    ...fromSpec(verificationFileLinkSpec),
    changes: "none",
    action: at("billing/bank-verification-actions", "openVerificationFileAction"),
    agent: false,
    agentNote: BANK_VERIFICATION,
  },
  // -------------------------------------------------------------------------
  // Bank statement import (business/collections/statement-actions.ts, slice 6.4)
  // -------------------------------------------------------------------------
  {
    name: "statements.summary",
    description:
      "Counts statement imports, lines not yet matched, suspected duplicates waiting and lines ignored.",
    kind: "read",
    audience: "manager",
    roles: STATEMENT_SUMMARY_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => loadStatementSummary(supabase, organisationId),
    agent: true,
  },
  {
    name: "statements.start_upload",
    description:
      "Prepares the upload of a bank statement file to the private statement store for one account.",
    kind: "write",
    audience: "manager",
    ...fromSpec(startStatementUploadSpec),
    changes: "none",
    action: at("business/collections/statement-actions", "startStatementUploadAction"),
    agent: false,
    agentNote: STATEMENT_NOTE,
  },
  {
    name: "statements.read_file",
    description:
      "Reads an uploaded statement's first rows and suggests which column holds each value.",
    kind: "read",
    audience: "manager",
    roles: STATEMENT_EDITORS,
    input: statementFileSchema,
    changes: "none",
    action: at("business/collections/statement-actions", "readStatementAction"),
    agent: false,
    agentNote: STATEMENT_NOTE,
  },
  {
    name: "statements.preview_import",
    description:
      "Works out what importing a statement will do: totals, repeats, suspected duplicates and refused rows.",
    kind: "read",
    audience: "manager",
    roles: STATEMENT_EDITORS,
    input: previewStatementSchema,
    changes: "none",
    action: at("business/collections/statement-actions", "previewStatementAction"),
    agent: false,
    agentNote: STATEMENT_NOTE,
  },
  {
    name: "statements.import",
    description:
      "Imports a bank statement's lines into one company account, once per file, skipping lines already imported.",
    kind: "money",
    audience: "manager",
    ...fromSpec(importStatementSpec),
    changes: "many",
    action: at("business/collections/statement-actions", "importStatementAction"),
    agent: false,
    agentNote: `${STATEMENT_NOTE} The confirm step is statements.preview_import.`,
  },
  {
    name: "statements.resolve_duplicate",
    description:
      "Keeps a suspected duplicate statement line as its own line, or ignores it as an earlier line again, with a reason.",
    kind: "write",
    audience: "manager",
    ...fromSpec(resolveDuplicateSpec),
    changes: "one",
    action: at("business/collections/statement-actions", "resolveDuplicateAction"),
    agent: false,
    agentNote: STATEMENT_NOTE,
  },
  {
    name: "statements.ignore_line",
    description:
      "Ignores a statement line that isn't a client payment or a payout, such as a loan, with a reason.",
    kind: "write",
    audience: "manager",
    ...fromSpec(ignoreLineSpec),
    changes: "one",
    action: at("business/collections/statement-actions", "ignoreStatementLineAction"),
    agent: false,
    agentNote: STATEMENT_NOTE,
  },

  // -------------------------------------------------------------------------
  // Payroll payout debits (business/collections/payout-match-actions.ts, slice 6.9)
  // -------------------------------------------------------------------------
  {
    name: "payout_matches.summary",
    description:
      "Counts salary debits matched to payroll bank files, debits not matched yet and payslips paid outside the file.",
    kind: "read",
    audience: "manager",
    roles: PAYOUT_MATCHERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => loadPayoutMatchSummary(supabase, organisationId),
    agent: true,
  },
  {
    name: "payout_matches.confirm",
    description:
      "Confirms that a bank statement debit paid a payroll bank file or one worker in it, with a reason.",
    kind: "money",
    audience: "manager",
    ...fromSpec(confirmPayoutMatchSpec),
    changes: "many",
    action: at("business/collections/payout-match-actions", "confirmPayoutMatchAction"),
    preview: previewConfirmPayoutMatchCapability,
    agent: false,
    agentNote: PAYOUT_MATCH_NOTE,
  },
  {
    name: "payout_matches.reverse",
    description:
      "Reverses a payroll payout match with a reason: the workers wait for the statement again.",
    kind: "money",
    audience: "manager",
    ...fromSpec(reversePayoutMatchSpec),
    changes: "many",
    action: at("business/collections/payout-match-actions", "reversePayoutMatchAction"),
    preview: previewReversePayoutMatchCapability,
    agent: false,
    agentNote: PAYOUT_MATCH_NOTE,
  },
  {
    name: "payout_matches.mark_paid_outside_file",
    description:
      "Records a payslip left out of a released run's bank file as paid by the company's own transfer, so no other file pays it.",
    kind: "money",
    audience: "manager",
    ...fromSpec(markPaidOutsideSpec),
    changes: "many",
    action: at("business/collections/payout-match-actions", "markPaidOutsideAction"),
    preview: previewMarkPaidOutsideCapability,
    agent: false,
    agentNote: PAYOUT_MATCH_NOTE,
  },

  // -------------------------------------------------------------------------
  // Matching, payments and client credit (business/collections/payment-actions.ts, slice 6.5)
  // -------------------------------------------------------------------------
  {
    name: "payments.summary",
    description:
      "Counts and totals of money in: outstanding, overdue, payments confirmed, what came in a month, credits waiting.",
    kind: "read",
    audience: "manager",
    roles: ["owner", "super_admin", "admin", "finance"],
    input: paymentsSummaryInput,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }, input) => {
      const { month } = paymentsSummaryInput.parse(input ?? {});
      const today = await organisationToday(supabase, organisationId);
      return loadPaymentsSummary(supabase, organisationId, today, monthUpTo(month, today));
    },
    agent: true,
  },
  {
    name: "payments.confirm",
    description:
      "Records a bank credit as a payment of invoices, with the WHT and VAT withheld and any credit kept.",
    kind: "money",
    audience: "manager",
    ...fromSpec(confirmPaymentSpec),
    changes: "many",
    action: at("business/collections/payment-actions", "confirmPaymentAction"),
    preview: previewConfirmPaymentCapability,
    // Role parity Finance (owner, 3 Dec 2026): a money card (LIRA_MONEY_CARDS), only exactly as
    // Collections suggests, to posted invoices, and never when receipts are emailed to clients.
    agent: true,
  },
  {
    name: "payments.keep_as_credit",
    description: "Keeps a bank statement credit as the client's credit, with a reason.",
    kind: "money",
    audience: "manager",
    ...fromSpec(keepAsCreditSpec),
    changes: "many",
    action: at("business/collections/payment-actions", "keepAsCreditAction"),
    preview: previewKeepAsCreditCapability,
    agent: false,
    agentNote: PAYMENT_NOTE,
  },
  {
    name: "payments.allocate",
    description:
      "Allocates money a reversal put back on a payment to the client's open invoices, or keeps it as credit.",
    kind: "money",
    audience: "manager",
    ...fromSpec(allocatePaymentSpec),
    changes: "many",
    action: at("business/collections/payment-actions", "allocatePaymentAction"),
    preview: previewAllocatePaymentCapability,
    // Role parity Finance (owner, 3 Dec 2026): a money card, cash to one posted invoice of the
    // payment's client; WHT or VAT withheld and credit kept stay on the screen.
    agent: true,
  },
  {
    name: "payments.reverse_allocation",
    description:
      "Reverses one allocation of a payment or of client credit with a reason: the invoice owes it again.",
    kind: "money",
    audience: "manager",
    ...fromSpec(reverseAllocationSpec),
    changes: "many",
    action: at("business/collections/payment-actions", "reverseAllocationAction"),
    preview: previewReverseAllocationCapability,
    agent: false,
    agentNote: PAYMENT_NOTE,
  },
  {
    name: "payments.apply_credit",
    description: "Applies some of a client's credit to one of that client's open invoices.",
    kind: "money",
    audience: "manager",
    ...fromSpec(applyCreditSpec),
    changes: "many",
    action: at("business/collections/payment-actions", "applyCreditAction"),
    preview: previewApplyCreditCapability,
    agent: false,
    agentNote: PAYMENT_NOTE,
  },
  {
    name: "payments.record_by_hand",
    description:
      "Marks invoices paid by hand (date, amount, method) before a bank statement shows the payment.",
    kind: "money",
    audience: "manager",
    ...fromSpec(recordHandSpec),
    changes: "many",
    action: at("business/collections/payment-actions", "recordHandPaymentAction"),
    preview: previewRecordHandCapability,
    agent: false,
    agentNote: HAND_NOTE,
  },
  {
    name: "payments.reverse_by_hand",
    description: "Reverses a payment entered by hand, with a reason: the invoices owe it again.",
    kind: "money",
    audience: "manager",
    ...fromSpec(reverseHandSpec),
    changes: "many",
    action: at("business/collections/payment-actions", "reverseHandPaymentAction"),
    preview: previewReverseHandCapability,
    agent: false,
    agentNote: HAND_NOTE,
  },
  {
    name: "payments.check_cash",
    description: "Says that cash entered by hand was checked by someone else.",
    kind: "money",
    audience: "manager",
    ...fromSpec(checkCashSpec),
    changes: "many",
    action: at("business/collections/payment-actions", "checkHandCashAction"),
    preview: previewCheckCashCapability,
    agent: false,
    agentNote: HAND_NOTE,
  },
  {
    name: "payments.link_by_hand",
    description: "Says a bank credit is the payment entered by hand, so the money counts once.",
    kind: "money",
    audience: "manager",
    ...fromSpec(linkHandSpec),
    changes: "many",
    action: at("business/collections/payment-actions", "linkHandPaymentsAction"),
    preview: previewLinkHandCapability,
    agent: false,
    agentNote: HAND_NOTE,
  },
  {
    name: "payments.unlink_by_hand",
    description:
      "Takes away the link between a bank credit and a payment entered by hand, with a reason.",
    kind: "money",
    audience: "manager",
    ...fromSpec(unlinkHandSpec),
    changes: "many",
    action: at("business/collections/payment-actions", "unlinkHandPaymentsAction"),
    preview: previewUnlinkHandCapability,
    agent: false,
    agentNote: HAND_NOTE,
  },
  {
    name: "payments.replace_by_hand",
    description:
      "Reverses a payment entered by hand and records the bank credit's own figures instead.",
    kind: "money",
    audience: "manager",
    ...fromSpec(replaceHandSpec),
    changes: "many",
    action: at("business/collections/payment-actions", "replaceHandPaymentsAction"),
    preview: previewReplaceHandCapability,
    agent: false,
    agentNote: HAND_NOTE,
  },
  {
    name: "payments.apart_by_hand",
    description: "Says a bank credit and a payment entered by hand are different payments.",
    kind: "money",
    audience: "manager",
    ...fromSpec(apartHandSpec),
    changes: "many",
    action: at("business/collections/payment-actions", "tellHandPaymentsApartAction"),
    preview: previewApartHandCapability,
    agent: false,
    agentNote: HAND_NOTE,
  },

  // -------------------------------------------------------------------------
  // Credit notes, client credit refunds and WHT credit notes (collections/credit-note-actions.ts,
  // slice 6.7)
  // -------------------------------------------------------------------------
  {
    name: "credit_notes.summary",
    description:
      "Counts and totals of credit notes this month, client credit held and WHT credit notes still awaited.",
    kind: "read",
    audience: "manager",
    roles: CREDIT_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) =>
      loadCreditNotesSummary(supabase, organisationId, lagosToday()),
    agent: true,
  },
  {
    name: "credit_notes.post",
    description:
      "Credits a posted invoice's lines in full or in part with a reason, optionally freeing their approved work to bill again.",
    kind: "money",
    audience: "manager",
    ...fromSpec(postCreditNoteSpec),
    changes: "many",
    action: at("business/collections/credit-note-actions", "postCreditNoteAction"),
    preview: postCreditNotePreview,
    agent: false,
    agentNote: CREDIT_NOTE_NOTE,
  },
  {
    name: "credit_notes.send",
    description:
      "Emails a credit note with its PDF to the client's billing contacts, copying the invoice email.",
    kind: "write",
    audience: "manager",
    ...fromSpec(sendCreditNoteSpec),
    changes: "one",
    action: at("business/collections/credit-note-actions", "sendCreditNoteAction"),
    preview: sendCreditNotePreview,
    agent: false,
    agentNote:
      "Email to a client is a person's decision, on the screen (LIRA.md: never sends to clients).",
  },
  {
    name: "credit_notes.pdf",
    description:
      "Opens a credit note's PDF through a 60-second link (owner, Finance) and records it.",
    kind: "read",
    audience: "manager",
    ...fromSpec(downloadCreditNotePdfSpec),
    changes: "none",
    action: at("business/collections/credit-note-actions", "downloadCreditNotePdfAction"),
    agent: false,
    agentNote: "A client document is downloaded by a person on the screen.",
  },
  {
    name: "client_credit.refund",
    description:
      "Records the company's own transfer of a client's credit back to it, with the day and the bank's reference.",
    kind: "money",
    audience: "manager",
    ...fromSpec(recordCreditRefundSpec),
    changes: "many",
    action: at("business/collections/credit-note-actions", "recordRefundAction"),
    preview: recordRefundPreview,
    agent: false,
    agentNote: CREDIT_NOTE_NOTE,
  },
  {
    name: "client_credit.match_refund",
    description:
      "Matches a recorded refund of client credit to the bank statement debit that paid it.",
    kind: "money",
    audience: "manager",
    ...fromSpec(matchRefundSpec),
    changes: "many",
    action: at("business/collections/credit-note-actions", "matchRefundAction"),
    preview: matchRefundPreview,
    agent: false,
    agentNote: CREDIT_NOTE_NOTE,
  },
  {
    name: "wht_credit_notes.record",
    description:
      "Records a client's WHT credit note for a whole invoice or for named payments, with an optional scan.",
    kind: "money",
    audience: "manager",
    ...fromSpec(recordWhtCreditNoteSpec()),
    changes: "many",
    action: at("business/collections/credit-note-actions", "recordWhtCreditNoteAction"),
    preview: recordWhtCreditNotePreview,
    agent: false,
    agentNote: CREDIT_NOTE_NOTE,
  },
  {
    name: "wht_credit_notes.void",
    description:
      "Voids a WHT credit note recorded by mistake, with a reason: its payments are awaited again.",
    kind: "money",
    audience: "manager",
    ...fromSpec(voidWhtCreditNoteSpec),
    changes: "many",
    action: at("business/collections/credit-note-actions", "voidWhtCreditNoteAction"),
    preview: voidWhtCreditNotePreview,
    agent: false,
    agentNote: CREDIT_NOTE_NOTE,
  },
  {
    name: "wht_credit_notes.scan",
    description:
      "Opens the scan of a client's WHT credit note through a 60-second link (owner, Finance).",
    kind: "read",
    audience: "manager",
    ...fromSpec(openWhtScanSpec),
    changes: "none",
    action: at("business/collections/credit-note-actions", "openWhtScanAction"),
    agent: false,
    agentNote: "A client's tax document is opened by a person on the screen.",
  },
  {
    name: "wht_credit_notes.spread",
    description:
      "Gives an invoice-wide WHT credit note's share still waiting to the invoice's payments made since, in proportion.",
    kind: "money",
    audience: "manager",
    ...fromSpec(spreadWhtCreditNoteSpec),
    changes: "many",
    action: at("business/collections/credit-note-actions", "spreadWhtCreditNoteAction"),
    preview: spreadWhtCreditNotePreview,
    agent: false,
    agentNote: CREDIT_NOTE_NOTE,
  },
  {
    name: "vat_proofs.record",
    description:
      "Records a client's proof of VAT withheld for payments with VAT withheld, with an optional scan.",
    kind: "money",
    audience: "manager",
    ...fromSpec(recordVatProofSpec()),
    changes: "many",
    action: at("business/collections/credit-note-actions", "recordVatProofAction"),
    preview: recordVatProofPreview,
    agent: false,
    agentNote: CREDIT_NOTE_NOTE,
  },
  {
    name: "vat_proofs.void",
    description:
      "Voids a proof of VAT withheld recorded by mistake, with a reason: its payments are awaited again.",
    kind: "money",
    audience: "manager",
    ...fromSpec(voidVatProofSpec),
    changes: "many",
    action: at("business/collections/credit-note-actions", "voidVatProofAction"),
    preview: voidVatProofPreview,
    agent: false,
    agentNote: CREDIT_NOTE_NOTE,
  },
  {
    name: "vat_proofs.scan",
    description:
      "Opens the scan of a client's proof of VAT withheld through a 60-second link (owner, Finance).",
    kind: "read",
    audience: "manager",
    ...fromSpec(openVatProofScanSpec),
    changes: "none",
    action: at("business/collections/credit-note-actions", "openVatProofScanAction"),
    agent: false,
    agentNote: "A client's tax document is opened by a person on the screen.",
  },

  // -------------------------------------------------------------------------
  // Receipts (business/collections/receipt-actions.ts, slice 6.6)
  // -------------------------------------------------------------------------
  {
    name: "receipts.send",
    description:
      "Emails a payment's receipt again, with its PDF, to the client's billing contacts, copying the invoice email.",
    kind: "write",
    audience: "manager",
    ...fromSpec(sendReceiptSpec),
    changes: "one",
    action: at("business/collections/receipt-actions", "sendReceiptAction"),
    preview: sendReceiptPreview,
    agent: false,
    agentNote:
      "Email to a client is a person's step on the screen; the server sends receipts on its own only when a payment is confirmed (docs/PHASE_6.md decision 29).",
  },
  {
    name: "receipts.pdf",
    description: "Opens a receipt's PDF through a 60-second link (owner, Finance) and records it.",
    kind: "read",
    audience: "manager",
    ...fromSpec(downloadReceiptPdfSpec),
    changes: "none",
    action: at("business/collections/receipt-actions", "downloadReceiptPdfAction"),
    agent: false,
    agentNote: "The PDF names the client and what it paid; a person downloads it, never Lira.",
  },

  // -------------------------------------------------------------------------
  // Ageing and reminders (business/collections/reminder-actions.ts, slice 6.8)
  // -------------------------------------------------------------------------
  {
    name: "ageing.summary",
    description:
      "Ageing of what clients owe by days past due: totals per bucket, the clients behind them and the oldest invoice numbers.",
    kind: "read",
    audience: "manager",
    roles: AGEING_READERS,
    input: null,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }) =>
      loadAgeingSummary(
        supabase,
        organisationId,
        await organisationToday(supabase, organisationId),
      ),
    agent: true,
  },
  {
    // Pausing changes no money and sends nothing (docs/PHASE_6.md "Lira groundwork": agent true
    // for pausing reminders), so Lira may offer it, with this preview as its confirmation card.
    name: "reminders.pause",
    description:
      "Pauses payment reminders for a client or one of its invoices, with a reason; none go until resumed.",
    kind: "write",
    audience: "manager",
    ...fromSpec(pauseRemindersSpec),
    changes: "one",
    action: at("business/collections/reminder-actions", "pauseRemindersAction"),
    preview: pauseRemindersPreview,
    agent: true,
  },
  {
    name: "reminders.resume",
    description:
      "Resumes payment reminders for a client or one of its invoices; the next goes when it falls due.",
    kind: "write",
    audience: "manager",
    ...fromSpec(resumeRemindersSpec),
    changes: "one",
    action: at("business/collections/reminder-actions", "resumeRemindersAction"),
    preview: resumeRemindersPreview,
    agent: true,
  },
  {
    // Slice L2.8 (decision 38): the person sends it themselves; Metalira never does. The model
    // drafts the opening only; Copy adds the account in full for owner and Finance (pii.reveal).
    name: "invoices.reminder_text",
    description:
      "Drafts a payment reminder for one posted invoice that the person copies and sends themselves.",
    kind: "write",
    audience: "manager",
    ...fromSpec(reminderTextSpec),
    changes: "none",
    action: at("business/collections/reminder-text-actions", "reminderTextAction"),
    preview: reminderTextPreview,
    agent: true,
  },

  // -------------------------------------------------------------------------
  // Change requests, imports, own requests, staff IDs (people/*)
  // -------------------------------------------------------------------------
  {
    name: "people.resolve_change_request",
    description: "Marks a worker's change request done or declined.",
    kind: "write",
    audience: "manager",
    ...fromSpec(resolveChangeRequestSpec),
    changes: "one",
    action: at("people/change-request-actions", "resolveChangeRequestAction"),
    preview: previewResolveChangeRequest,
    // Role parity HR (owner decision 2, 3 Dec 2026): a decision card; not for requests about
    // contact details or personal numbers (owner's delegation).
    agent: true,
  },
  // Slice 2.5: the company's own fields (HR-only ones never reach Lira) and the org chart.
  {
    name: "people.own_fields",
    description:
      "What the company's own fields say about one named person, such as uniform size or languages.",
    kind: "read",
    audience: "manager",
    roles: OWN_FIELD_READERS,
    input: personNameInput,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }, input) =>
      loadOwnFieldsForLira(supabase, organisationId, personNameInput.parse(input)),
    agent: true,
  },
  {
    name: "people.reports_to",
    description:
      "Who one named person reports to, and who reports to them, with their job title and department.",
    kind: "read",
    audience: "manager",
    roles: OWN_FIELD_READERS,
    input: personNameInput,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }, input) =>
      loadReportsToForLira(supabase, organisationId, personNameInput.parse(input)),
    agent: true,
  },
  {
    name: "own_fields.save",
    description: "Adds, changes, archives or brings back one of the company's own fields.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveOwnFieldSpec),
    changes: "one",
    action: at("people/own-fields-actions", "saveOwnFieldAction"),
    agent: false,
    agentNote: OWN_FIELDS_ON_SCREEN,
  },
  {
    name: "own_fields.move",
    description: "Moves one of the company's own fields up or down the list.",
    kind: "write",
    audience: "manager",
    ...fromSpec(moveOwnFieldSpec),
    changes: "one",
    action: at("people/own-fields-actions", "moveOwnFieldAction"),
    agent: false,
    agentNote: OWN_FIELDS_ON_SCREEN,
  },
  {
    name: "own_fields.fill_in",
    description: "Fills in one person's answers to the company's own fields.",
    kind: "write",
    audience: "manager",
    ...fromSpec(fillOwnFieldsSpec),
    changes: "one",
    action: at("people/own-fields-actions", "fillOwnFieldsAction"),
    agent: false,
    agentNote: OWN_FIELDS_ON_SCREEN,
  },
  {
    name: "own_fields.fill_in_file",
    description: "Fills in many people's answers to the company's own fields from a file.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveOwnFieldFileSpec),
    changes: "many",
    action: at("people/own-fields-actions", "ownFieldFileAction"),
    agent: false,
    agentNote: OWN_FIELDS_ON_SCREEN,
  },
  {
    name: "people.change_requests",
    description:
      "Lists the open change requests workers sent from the app: who, about what and when, never their words.",
    kind: "read",
    audience: "manager",
    roles: CHANGE_REQUEST_HANDLERS,
    input: null,
    changes: "none",
    action: null,
    read: async (ctx) => changeRequestsForModel(await loadOpenChangeRequests(ctx)),
    agent: true,
  },
  {
    name: "imports.start",
    description: "Starts an employee import and returns where to upload the file.",
    kind: "write",
    audience: "manager",
    ...fromSpec(startImportSpec),
    changes: "one",
    action: at("people/imports/actions", "startImportUpload"),
    agent: false,
    agentNote: "Takes a file upload.",
  },
  {
    name: "imports.check",
    description: "Checks an uploaded employee file and stores each row's result.",
    kind: "write",
    audience: "manager",
    ...fromSpec(checkImportSpec),
    changes: "many",
    action: at("people/imports/actions", "checkImportUpload"),
    agent: false,
    agentNote:
      "Reads the uploaded file, which holds personal data. In Lira's panel it runs on the person's own click when they attach a file (slice L2.5), as on the import screen; the model reads only `imports.review`.",
  },
  {
    name: "imports.review",
    description:
      "Counts an attached employee file's rows ready, held back and imported, and why each held row is held.",
    kind: "read",
    audience: "manager",
    roles: PEOPLE_IMPORTERS,
    input: importReviewInput,
    changes: "none",
    action: null,
    // Slice L2.5, decision 1: row numbers, columns and a fixed sentence per problem code only.
    read: async (ctx, input) => loadImportReview(ctx, importReviewInput.parse(input).batchId),
    agent: true,
  },
  {
    name: "imports.apply_fix",
    description: "Applies a one-click fix to the rows of an import held back for it.",
    kind: "write",
    audience: "manager",
    ...fromSpec(applyImportFixSpec),
    changes: "many",
    action: at("people/imports/actions", "applyImportFix"),
    // Slice L2.5, owner decision 1: a Lira card for the row's own suggested fix.
    preview: previewApplyImportFix,
    agent: true,
  },
  {
    name: "imports.commit",
    description: "Imports the checked rows: employees, first pay rates and mapping.",
    // Money: it creates employees with their first dated pay rates (rule 3). Slice L2.5, owner
    // decision 1 ("committing the import is a confirmation card"): one of the named money cards
    // (LIRA_MONEY_CARDS in src/server/lira/cards.ts). It pays nothing and moves no money;
    // bank details from a Lira import always wait for a second approver (migration
    // 20261204120000). Any change to commit_import_batch's pay behaviour needs a money review.
    kind: "money",
    audience: "manager",
    ...fromSpec(commitImportSpec),
    changes: "many",
    action: at("people/imports/actions", "commitImport"),
    preview: previewCommitImport,
    agent: true,
  },
  {
    name: "imports.cancel",
    description: "Cancels an import and clears its stored personal data.",
    kind: "write",
    audience: "manager",
    ...fromSpec(cancelImportSpec),
    changes: "many",
    action: at("people/imports/actions", "cancelImport"),
    agent: false,
    agentNote: NO_PREVIEW,
  },
  {
    name: "me.request_bank_change",
    description: "A worker asks to change their own bank details; HR approves.",
    kind: "money",
    audience: "worker",
    roles: [],
    input: ownBankChangeSchema,
    changes: "one",
    action: at("people/own-request-actions", "requestOwnBankChangeAction"),
    agent: false,
    agentNote: PERSONAL,
  },
  {
    name: "me.lookup_bank_account",
    description: "Asks the bank network for the account name of a worker's own new account.",
    kind: "read",
    audience: "worker",
    roles: [],
    input: ownBankLookupSchema,
    changes: "none",
    action: at("people/own-request-actions", "lookupOwnBankAccountAction"),
    agent: false,
    agentNote: LOOKUP,
  },
  {
    name: "me.request_change",
    description: "A worker asks HR to change something on their record.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: ownChangeRequestSchema,
    changes: "one",
    action: at("people/own-request-actions", "requestOwnChangeAction"),
    agent: false,
    agentNote: "Worker app only.",
  },
  {
    name: "staff_ids.request_correction",
    description: "Asks to correct an employee's staff ID; a second person approves.",
    kind: "write",
    audience: "manager",
    ...fromSpec(requestStaffIdCorrectionSpec),
    changes: "one",
    action: at("people/staff-id-actions", "requestStaffIdCorrectionAction"),
    // Role parity RP.HR-2: a Lira card (src/server/lira/hr2-cards.ts); a second person decides.
    preview: previewStaffIdRequest,
    agent: true,
  },
  {
    name: "staff_ids.decide_correction",
    description: "Approves or refuses a staff ID correction raised by someone else.",
    kind: "write",
    audience: "manager",
    ...fromSpec(decideStaffIdCorrectionSpec),
    changes: "many",
    action: at("people/staff-id-actions", "decideStaffIdCorrectionAction"),
    agent: false,
    agentNote: SECOND_APPROVER,
  },
  {
    name: "staff_ids.withdraw_correction",
    description: "Withdraws one's own pending staff ID correction.",
    kind: "write",
    audience: "manager",
    ...fromSpec(withdrawStaffIdCorrectionSpec),
    changes: "one",
    action: at("people/staff-id-actions", "withdrawStaffIdCorrectionAction"),
    // Role parity RP.HR-2: a Lira card (src/server/lira/hr2-cards.ts); the requester only.
    preview: previewStaffIdWithdraw,
    agent: true,
  },
  {
    name: "people.unlock_sign_in",
    description: "Lifts a worker's phone sign-in lockout after wrong PINs.",
    kind: "write",
    audience: "manager",
    ...fromSpec(unlockSignInSpec),
    changes: "one",
    action: at("people/staff-id-actions", "unlockSignInAction"),
    agent: false,
    agentNote: "Restores sign-in access: kept to people.",
  },

  // -------------------------------------------------------------------------
  // My team (people/team.ts, slice 4.0): a line manager's reportees, safe columns only
  // -------------------------------------------------------------------------
  {
    name: "team.members",
    description:
      "Lists the people who report to the signed-in line manager: job, department, status, start date and mapped sites.",
    kind: "read",
    audience: "manager",
    roles: TEAM_READERS,
    input: null,
    changes: "none",
    action: null,
    // Lira gets no phone numbers or email addresses: it never contacts anyone directly.
    read: async ({ supabase, organisationId }) =>
      (await loadTeamMembers(supabase, organisationId)).map((m) => ({
        ...m,
        phone: null,
        email: null,
      })),
    agent: true,
  },
  {
    name: "team.summary",
    description:
      "Counts the line manager's reportees by status, those clocked in by a supervisor and those with no site.",
    kind: "read",
    audience: "manager",
    roles: TEAM_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => loadTeamSummary(supabase, organisationId),
    agent: true,
  },
  // My team (people/team-actions.ts, slice 4.7): assign within the crew, and the page's counts.
  {
    name: "team.assign_shift",
    description:
      "Assigns one of the line manager's reportees to an open shift at their team's site.",
    kind: "write",
    audience: "manager",
    ...fromSpec(teamAssignShiftSpec),
    changes: "one",
    action: at("people/team-actions", "assignTeamShiftAction"),
    // Slice L2.7 (decision 35): a one-row card; the line manager confirms each change.
    preview: previewTeamAssign,
    agent: true,
  },
  {
    name: "team.remove_shift",
    description:
      "Takes one of the line manager's reportees off a shift at their team's site that hasn't started.",
    kind: "write",
    audience: "manager",
    ...fromSpec(teamRemoveAssignmentSpec),
    changes: "one",
    action: at("people/team-actions", "removeTeamShiftAction"),
    // Slice L2.7 (decision 35): a one-row card; the line manager confirms each change.
    preview: previewTeamRemove,
    agent: true,
  },
  {
    name: "team.shifts",
    description:
      "Lists the reportees' coming shifts and the open shifts at the team's sites, up to 14 days ahead.",
    kind: "read",
    audience: "manager",
    roles: TEAM_READERS,
    input: teamRosterInput,
    changes: "none",
    action: null,
    // Names, posts, sites and hours with the ids the team shift cards take; no contact details.
    read: ({ supabase, organisationId }, input) =>
      loadTeamRosterForLira(supabase, organisationId, teamRosterInput.parse(input ?? {})),
    agent: true,
  },
  {
    name: "team.board_summary",
    description:
      "Counts My team today and names who is late, a no-show, has leave to decide or open days; hours, queries, open shifts.",
    kind: "read",
    audience: "manager",
    roles: TEAM_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => loadMyTeamSummary(supabase, organisationId),
    agent: true,
  },
  {
    // Slice L2.8 (decision 34): fixed words, the worker's own line manager, at most one a shift
    // (enforced in the database).
    name: "team.nudge_no_show",
    description:
      "Sends a no-show on the person's team one fixed message in the worker app and by email; at most one a shift.",
    kind: "write",
    audience: "manager",
    ...fromSpec(nudgeNoShowSpec),
    changes: "one",
    action: at("workforce/no-show-nudge-actions", "nudgeNoShowAction"),
    preview: nudgeNoShowPreview,
    agent: true,
  },

  // -------------------------------------------------------------------------
  // Queries and the HR file (people/query-actions.ts, slice 4.6)
  // -------------------------------------------------------------------------
  {
    name: "queries.raise",
    description:
      "Raises a disciplinary or HR query about one employee with a reply-by date, and tells them in the app.",
    kind: "write",
    audience: "manager",
    ...fromSpec(raiseQuerySpec),
    changes: "one",
    action: at("people/query-actions", "raiseQueryAction"),
    agent: false,
    agentNote: QUERY_DECISION,
  },
  {
    name: "queries.follow_up",
    description: "Adds a manager's follow-up to an open query; the employee is told in the app.",
    kind: "write",
    audience: "manager",
    ...fromSpec(followUpQuerySpec),
    changes: "one",
    action: at("people/query-actions", "followUpQueryAction"),
    agent: false,
    agentNote: QUERY_DECISION,
  },
  {
    name: "queries.close",
    description: "Closes an open query with an outcome note that stays on the employee's HR file.",
    kind: "write",
    audience: "manager",
    ...fromSpec(closeQuerySpec),
    changes: "one",
    action: at("people/query-actions", "closeQueryAction"),
    agent: false,
    agentNote: QUERY_DECISION,
  },
  {
    name: "queries.withdraw",
    description:
      "Withdraws a query the signed-in manager raised, with a reason kept on the HR file.",
    kind: "write",
    audience: "manager",
    ...fromSpec(withdrawQuerySpec),
    changes: "one",
    action: at("people/query-actions", "withdrawQueryAction"),
    agent: false,
    agentNote: QUERY_DECISION,
  },
  {
    name: "queries.summary",
    description:
      "Counts the queries the manager may see: open, overdue, replied and raised in the last 30 days.",
    kind: "read",
    audience: "manager",
    roles: HR_FILE_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) =>
      loadQueriesSummary(supabase, organisationId, lagosToday()),
    agent: true,
  },
  // Slice L2.15 (owner decision 45, answer 3 of 3 Dec 2026): neutral wording for HR or the owner
  // to edit and raise themselves; line managers ask HR. The model writes placeholders; the server
  // fills them when the person opens the New query form. Nothing is saved or sent.
  {
    name: "queries.draft",
    description:
      "Drafts a neutral lateness or absence query for HR or the owner to edit and send on the form; never sends one.",
    kind: "read",
    audience: "manager",
    roles: [...QUERY_DRAFTERS],
    input: queryDraftInput,
    changes: "none",
    action: null,
    read: (ctx, input) => queryDraft(ctx, queryDraftInput.parse(input ?? {})),
    agent: true,
  },
  {
    // Slice L2.20 (security review L3): the HR file posts the draft link's fragment, so the
    // draft's wording is never in a URL the server logs. Checked and filled on the server.
    name: "queries.open_draft",
    description:
      "Opens a query draft link from Lira on the employee's page and fills the New query form; nothing is saved.",
    kind: "read",
    audience: "manager",
    roles: [...QUERY_DRAFTERS],
    input: openQueryDraftSchema,
    changes: "none",
    action: at("people/query-draft-actions", "openQueryDraftAction"),
    agent: false,
    agentNote: "Opened by the person from Lira's Open the form button; Lira makes the link.",
  },
  {
    name: "me.reply_to_query",
    description: "A worker replies to a query from their line manager or HR in the worker app.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: replyToQuerySchema,
    changes: "one",
    action: at("people/query-actions", "replyToQueryAction"),
    agent: false,
    agentNote: "A reply is the worker's own words, written in the worker app.",
  },

  // -------------------------------------------------------------------------
  // Consents and inbox (workforce/consent-actions.ts, inbox-actions.ts, slice 3.1)
  // -------------------------------------------------------------------------
  {
    name: "me.accept_consent",
    description: "A worker records reading the location or selfie notice before clocking in.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: consentKindSchema,
    changes: "one",
    action: at("workforce/consent-actions", "acceptConsentAction"),
    agent: false,
    agentNote: "Reading a notice is the worker's own act, in the worker app.",
  },
  {
    name: "me.withdraw_consent",
    description:
      "A worker withdraws their reading of the location or selfie notice; their supervisor clocks them in.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: consentKindSchema,
    changes: "one",
    action: at("workforce/consent-actions", "withdrawConsentAction"),
    agent: false,
    agentNote: "Reading a notice is the worker's own act, in the worker app.",
  },
  {
    name: "id_cards.set_enabled",
    description: "Turn employee ID cards on or off for the company.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setIdCardsSpec),
    changes: "one",
    action: at("people/id-card-actions", "setIdCardsAction"),
    agent: false,
    agentNote: ID_CARDS,
  },
  {
    name: "id_cards.make",
    description: "Make one person's ID card after checking the picture.",
    kind: "write",
    audience: "manager",
    ...fromSpec(makeIdCardSpec),
    changes: "one",
    action: at("people/id-card-actions", "makeIdCardAction"),
    agent: false,
    agentNote: ID_CARDS,
  },
  {
    name: "id_cards.make_many",
    description: "Make ID cards for up to 50 people whose pictures were each checked.",
    kind: "write",
    audience: "manager",
    ...fromSpec(makeIdCardsSpec),
    changes: "many",
    action: at("people/id-card-actions", "makeIdCardsAction"),
    agent: false,
    agentNote: ID_CARDS,
  },
  {
    name: "id_cards.replace",
    description: "Renew or replace one person's ID card.",
    kind: "write",
    audience: "manager",
    ...fromSpec(replaceIdCardSpec),
    changes: "one",
    action: at("people/id-card-actions", "replaceIdCardAction"),
    agent: false,
    agentNote: ID_CARDS,
  },
  {
    name: "id_cards.stop",
    description: "Stop a lost or unwanted ID card.",
    kind: "write",
    audience: "manager",
    ...fromSpec(stopIdCardSpec),
    changes: "one",
    action: at("people/id-card-actions", "stopIdCardAction"),
    agent: false,
    agentNote: ID_CARDS,
  },
  {
    name: "id_cards.give_notice",
    description: "Record giving somebody the ID card notice.",
    kind: "write",
    audience: "manager",
    ...fromSpec(giveIdCardNoticeSpec),
    changes: "one",
    action: at("people/id-card-actions", "giveIdCardNoticeAction"),
    agent: false,
    agentNote: ID_CARDS,
  },
  {
    name: "me.read_id_card_notice",
    description: "A manager records reading the ID card notice.",
    kind: "write",
    audience: "manager",
    ...fromSpec(readIdCardNoticeSpec),
    changes: "one",
    action: at("people/id-card-actions", "readManagerIdCardNoticeAction"),
    agent: false,
    agentNote: ID_CARDS,
  },
  {
    name: "me.remove_id_card_picture",
    description: "A manager removes the picture on their own ID card, which stops it.",
    kind: "write",
    audience: "manager",
    ...fromSpec(removeMyIdCardPictureSpec),
    changes: "one",
    action: at("people/id-card-actions", "removeManagerIdCardPictureAction"),
    agent: false,
    agentNote: ID_CARDS,
  },
  {
    name: "me.worker_read_id_card_notice",
    description: "A worker records reading the ID card notice.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: null,
    changes: "one",
    action: at("people/id-card-actions", "readWorkerIdCardNoticeAction"),
    agent: false,
    agentNote: ID_CARDS,
  },
  {
    name: "me.worker_remove_id_card_picture",
    description: "A worker removes the picture on their own ID card, which stops it.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: null,
    changes: "one",
    action: at("people/id-card-actions", "removeWorkerIdCardPictureAction"),
    agent: false,
    agentNote: ID_CARDS,
  },
  {
    name: "me.read_photo_notice",
    description: "A manager records reading the profile picture notice.",
    kind: "write",
    audience: "manager",
    ...fromSpec(readPhotoNoticeSpec),
    changes: "one",
    action: at("people/profile-photo-actions", "readPhotoNoticeAction"),
    agent: false,
    agentNote: PICTURE,
  },
  {
    name: "me.save_photo",
    description: "A manager adds or changes their own profile picture.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveMyPhotoSpec),
    changes: "one",
    action: at("people/profile-photo-actions", "saveMyPhotoAction"),
    agent: false,
    agentNote: PICTURE,
  },
  {
    name: "me.remove_photo",
    description: "A manager removes their own profile picture.",
    kind: "write",
    audience: "manager",
    ...fromSpec(removeMyPhotoSpec),
    changes: "one",
    action: at("people/profile-photo-actions", "removeMyPhotoAction"),
    agent: false,
    agentNote: PICTURE,
  },
  {
    name: "me.worker_read_photo_notice",
    description: "A worker records reading the profile picture notice.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: null,
    changes: "one",
    action: at("people/profile-photo-actions", "readWorkerPhotoNoticeAction"),
    agent: false,
    agentNote: PICTURE,
  },
  {
    name: "me.worker_save_photo",
    description: "A worker adds or changes their own profile picture.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: null,
    changes: "one",
    action: at("people/profile-photo-actions", "saveWorkerPhotoAction"),
    agent: false,
    agentNote: PICTURE,
  },
  {
    name: "me.worker_remove_photo",
    description: "A worker removes their own profile picture.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: null,
    changes: "one",
    action: at("people/profile-photo-actions", "removeWorkerOwnPhotoAction"),
    agent: false,
    agentNote: PICTURE,
  },
  {
    name: "people.remove_photo",
    description: "Removes an employee's profile picture, with a reason they see.",
    kind: "write",
    audience: "manager",
    ...fromSpec(removeWorkerPhotoSpec),
    changes: "one",
    action: at("people/profile-photo-actions", "removeWorkerPhotoAction"),
    agent: false,
    agentNote: PICTURE,
  },
  {
    name: "team.remove_photo",
    description: "Removes a manager's profile picture, with a reason they see.",
    kind: "write",
    audience: "manager",
    ...fromSpec(removeMemberPhotoSpec),
    changes: "one",
    action: at("people/profile-photo-actions", "removeMemberPhotoAction"),
    agent: false,
    agentNote: PICTURE,
  },
  {
    name: "me.read_app_notice",
    description:
      "A worker acknowledges the worker app notice (the current version), recording when they read it.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: z.object({}),
    changes: "one",
    action: at("workforce/app-notice-actions", "readAppNoticeAction"),
    agent: false,
    agentNote: "The worker reads the notice themselves, in the worker app.",
  },
  {
    name: "me.worker_lira_choice",
    description:
      "A worker records reading the Lira notice, or switches Lira off or on for themselves.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: workerLiraChoiceSchema,
    changes: "one",
    action: at("lira/worker/choice-actions", "recordWorkerLiraChoiceAction"),
    agent: false,
    agentNote: "Reading the notice and switching Lira off are the worker's own acts, on Me.",
  },
  {
    name: "me.mark_inbox_read",
    description: "A worker marks one inbox message, or all of them, as read.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: markReadSchema,
    changes: "many",
    action: at("workforce/inbox-actions", "markInboxReadAction"),
    agent: false,
    agentNote: "Worker app only.",
  },
  // -------------------------------------------------------------------------
  // Clock in and out (workforce/punch-actions.ts, slice 3.5)
  // -------------------------------------------------------------------------
  {
    name: "me.record_punch",
    description:
      "Records a worker's clock-in or clock-out from the phone's queue: server-corrected time, site check and flags.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: recordPunchSchema,
    changes: "one",
    action: at("workforce/punch-actions", "recordPunchAction"),
    agent: false,
    agentNote: "A clock-in is the worker's own, made on their phone at the site.",
  },
  {
    name: "me.record_break",
    description:
      "Records a worker's break from the phone's queue: start, end, or the answer at clock-out.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: recordBreakSchema,
    changes: "one",
    action: at("workforce/punch-actions", "recordBreakAction"),
    agent: false,
    agentNote: "A break is the worker's own, recorded on their phone.",
  },
  {
    name: "me.upload_punch_selfie",
    description: "Takes the selfie of a clock-in the worker just recorded.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: uploadSelfieSchema,
    changes: "one",
    action: at("workforce/punch-actions", "uploadPunchSelfieAction"),
    agent: false,
    agentNote: "A selfie is the worker's own, taken on their phone.",
  },
  // -------------------------------------------------------------------------
  // Manager clock-in (slice MC.1): links on the employee page, My time in the manager app
  // -------------------------------------------------------------------------
  {
    name: "people.start_clock_link",
    description:
      "Asks to link the manager login with an employee's email to their record, and emails them to accept.",
    kind: "write",
    audience: "manager",
    ...fromSpec(startManagerClockLinkSpec),
    changes: "one",
    action: at("people/manager-clock-link-actions", "startManagerClockLinkAction"),
    agent: false,
    agentNote:
      "Linking a login to a record is a sign-in change, made on the employee page (owner decision, 5 Dec 2026).",
  },
  {
    name: "people.cancel_clock_link",
    description: "Cancels a clock-in link still waiting for the manager to accept.",
    kind: "write",
    audience: "manager",
    ...fromSpec(cancelManagerClockLinkSpec),
    changes: "one",
    action: at("people/manager-clock-link-actions", "cancelManagerClockLinkAction"),
    agent: false,
    agentNote: "A sign-in change, on the employee page only.",
  },
  {
    name: "people.unlink_clock_link",
    description:
      "Unlinks a manager login from their employee record (owner or super admin), never on a day with clock-ins.",
    kind: "write",
    audience: "manager",
    ...fromSpec(unlinkManagerClockLinkSpec),
    changes: "many",
    action: at("people/manager-clock-link-actions", "unlinkManagerClockLinkAction"),
    agent: false,
    agentNote: "Owner or super admin only, on screen (owner decision, 5 Dec 2026).",
  },
  {
    name: "me.accept_clock_link",
    description:
      "A manager accepts the link to their own employee record, so they clock in from My time.",
    kind: "write",
    audience: "manager",
    ...fromSpec(acceptManagerClockLinkSpec),
    changes: "many",
    action: at("people/manager-clock-link-actions", "acceptManagerClockLinkAction"),
    agent: false,
    agentNote: "The person's own sign-in choice, made from their own login.",
  },
  {
    name: "me.decline_clock_link",
    description: "A manager declines a clock-in link waiting for them.",
    kind: "write",
    audience: "manager",
    ...fromSpec(declineManagerClockLinkSpec),
    changes: "one",
    action: at("people/manager-clock-link-actions", "declineManagerClockLinkAction"),
    agent: false,
    agentNote: "The person's own sign-in choice, made from their own login.",
  },
  {
    name: "me.link_own_record_sole_owner",
    description:
      "The company's only owner links their own login to their own employee record, after typing their password.",
    kind: "write",
    audience: "manager",
    ...fromSpec(linkOwnRecordSoleOwnerSpec),
    changes: "many",
    action: at("people/manager-clock-link-actions", "linkOwnRecordSoleOwnerAction"),
    agent: false,
    agentNote:
      "A sign-in change that needs the owner's password typed in the last 5 minutes (slice MC.3, owner 5 Dec 2026); refused through Lira in the database (MLMCD).",
  },
  {
    name: "me.record_punch_manager",
    description:
      "A manager linked to their own employee record clocks in or out from My time, with the worker app's checks.",
    kind: "write",
    audience: "manager",
    ...fromSpec(recordMyPunchSpec),
    changes: "one",
    action: at("workforce/my-time-actions", "recordMyPunchAction"),
    agent: false,
    agentNote: "A clock-in is the person's own, made at the site with their location.",
  },
  {
    name: "me.upload_punch_selfie_manager",
    description: "Takes the selfie of a clock-in a linked manager just recorded on My time.",
    kind: "write",
    audience: "manager",
    roles: MANAGER_ROLES,
    input: uploadSelfieSchema,
    changes: "one",
    action: at("workforce/my-time-actions", "uploadMySelfieAction"),
    agent: false,
    agentNote: "A selfie is the person's own, taken on their device.",
  },
  {
    name: "me.accept_notice_manager",
    description:
      "A linked manager records reading the location or selfie notice before their first clock-in.",
    kind: "write",
    audience: "manager",
    ...fromSpec(acceptMyNoticeSpec),
    changes: "one",
    action: at("workforce/my-time-actions", "acceptMyNoticeAction"),
    agent: false,
    agentNote: "Reading a notice is the person's own step, made before they clock in.",
  },
  {
    name: "me.read_app_notice_manager",
    description:
      "A linked manager records reading the worker app notice before their first clock-in.",
    kind: "write",
    audience: "manager",
    ...fromSpec(readMyAppNoticeSpec),
    changes: "one",
    action: at("workforce/my-time-actions", "readMyAppNoticeAction"),
    agent: false,
    agentNote: "Reading a notice is the person's own step, made before they clock in.",
  },
  // A linked manager's own self-service under "Me" (slice MC.2, owner 5 Dec 2026): the worker
  // app's own-record actions for the record the login is linked to. Never Lira: each is the
  // person's own step about their own record.
  {
    name: "me.dispute_day_manager",
    description:
      "A linked manager says one of their own days on My hours is wrong, with a reason; another manager decides.",
    kind: "write",
    audience: "manager",
    ...fromSpec(disputeMyDaySpec),
    changes: "many",
    action: at("workforce/my-self-service-actions", "disputeMyDayAction"),
    agent: false,
    agentNote: "A person's own statement about their own day, made on My hours.",
  },
  {
    name: "me.request_leave_manager",
    description:
      "A linked manager asks for their own leave from My leave; their record's line manager decides step 1.",
    kind: "write",
    audience: "manager",
    ...fromSpec(requestMyLeaveSpec),
    changes: "one",
    action: at("workforce/my-self-service-actions", "requestMyLeaveAction"),
    agent: false,
    agentNote: "Asking for leave is the person's own request, made on My leave.",
  },
  {
    name: "me.cancel_leave_manager",
    description: "A linked manager cancels their own leave request while it waits for a decision.",
    kind: "write",
    audience: "manager",
    ...fromSpec(cancelMyLeaveSpec),
    changes: "one",
    action: at("workforce/my-self-service-actions", "cancelMyLeaveAction"),
    agent: false,
    agentNote: "Cancelling is the person's own choice, made on My leave.",
  },
  {
    name: "me.withdraw_notice_manager",
    description:
      "A linked manager withdraws their location or selfie notice reading; My time clock-in stops until they read it again.",
    kind: "write",
    audience: "manager",
    ...fromSpec(withdrawMyNoticeSpec),
    changes: "one",
    action: at("workforce/my-self-service-actions", "withdrawMyNoticeAction"),
    agent: false,
    agentNote: "The person's own choice about their own location and selfie.",
  },
  {
    name: "me.agree_notice_manager",
    description:
      "A linked manager reads a location or selfie notice again from My time's notices page.",
    kind: "write",
    audience: "manager",
    ...fromSpec(acceptMyNoticeSpec),
    changes: "one",
    action: at("workforce/my-self-service-actions", "agreeMyNoticeAction"),
    agent: false,
    agentNote: "Reading a notice is the person's own step.",
  },
  {
    name: "me.payslip_pdf_manager",
    description:
      "A linked manager downloads one of their own released payslips from My pay through a 60-second link.",
    kind: "read",
    audience: "manager",
    ...fromSpec(downloadMyOwnPayslipSpec),
    changes: "none",
    action: at("workforce/my-self-service-actions", "downloadMyOwnPayslipAction"),
    agent: false,
    agentNote: "A person's own payslip, opened on My pay.",
  },
  {
    name: "punches.selfie_link",
    description: "Opens a clock-in selfie for 60 seconds, for a manager who may see it.",
    kind: "read",
    audience: "manager",
    roles: SELFIE_READERS,
    input: selfieLinkSchema,
    changes: "none",
    action: at("workforce/punch-actions", "punchSelfieLinkAction"),
    agent: false,
    agentNote: PERSONAL,
  },
  {
    name: "attendance.today_summary",
    description:
      "Counts today's clock-ins and clock-outs, and how many carry each flag (outside, late, no selfie and so on).",
    kind: "read",
    audience: "manager",
    roles: PUNCH_SUMMARY_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => loadTodayPunchSummary(supabase, organisationId),
    agent: true,
  },
  // -------------------------------------------------------------------------
  // Crew clock-in (workforce/crew-actions.ts, slice 3.6)
  // -------------------------------------------------------------------------
  {
    name: "crew.record_punch",
    description:
      "Records a supervisor's crew clock-in or clock-out from the phone's queue: one entry per person, marked by supervisor.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: recordCrewPunchSchema,
    changes: "many",
    action: at("workforce/crew-actions", "recordCrewPunchAction"),
    agent: false,
    agentNote:
      "A crew clock-in is made by the supervisor at the site, on their phone; the database checks the crew and the shift.",
  },
  {
    name: "crew.lira_clock_in",
    description:
      "Clocks in a supervisor's waiting crew at their site, with the phone's location inside the geofence at Confirm.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: liraClockInSchema,
    changes: "many",
    action: at("lira/supervisor/actions", "liraClockInAction"),
    preview: previewLiraClockIn,
    // Slice L2.21 S.2 (owner decision 1): only as a crew supervisor's Lira card, online, with
    // the location taken at Confirm; the direct action refuses.
    agent: true,
  },
  {
    name: "crew.upload_photo",
    description: "Takes the group photo of a crew clock-in the supervisor just recorded.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: uploadCrewPhotoSchema,
    changes: "one",
    action: at("workforce/crew-actions", "uploadCrewPhotoAction"),
    agent: false,
    agentNote: "A group photo is taken on the supervisor's phone, only when everyone in it agreed.",
  },
  {
    name: "attendance.crew_summary",
    description:
      "Counts today's crew clock-ins and clock-outs by supervisors, and how many had no group photo or were off site.",
    kind: "read",
    audience: "manager",
    roles: CREW_SUMMARY_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => loadTodayCrewSummary(supabase, organisationId),
    agent: true,
  },
  // -------------------------------------------------------------------------
  // My team in the worker app (workforce/crew-team-actions.ts, slice 4.7b)
  // -------------------------------------------------------------------------
  {
    name: "crew_team.summary",
    description: "Counts a supervisor's crew days to approve and leave requests waiting at step 1.",
    kind: "read",
    audience: "worker",
    roles: [],
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => loadCrewSummary(supabase, organisationId),
    // Slice L2.21: a crew supervisor's Lira may use it (LIRA_SUPERVISOR_READS).
    agent: true,
  },
  {
    name: "crew_team.days",
    description:
      "Lists a supervisor's crew days to approve or disputed in the last 35 days, at most 30, with the client of each site.",
    kind: "read",
    audience: "worker",
    roles: [],
    input: null,
    changes: "none",
    action: null,
    read: (ctx) => crewDaysRead(ctx),
    agent: true,
  },
  {
    name: "crew_team.leave",
    description:
      "Lists a supervisor's crew leave waiting at step 1: type, dates, days, balance and the shifts it would open.",
    kind: "read",
    audience: "worker",
    roles: [],
    input: null,
    changes: "none",
    action: null,
    read: (ctx) => crewLeaveRead(ctx),
    agent: true,
  },
  {
    name: "crew.today",
    description:
      "Shows a supervisor's crew today: each person's shift, site and client, leave, last clock-in and who is late and not in.",
    kind: "read",
    audience: "worker",
    roles: [],
    input: null,
    changes: "none",
    action: null,
    read: (ctx) => crewTodayRead(ctx),
    agent: true,
  },
  // -------------------------------------------------------------------------
  // Lira for crew supervisors (lira/supervisor/actions.ts, slice L2.21)
  // -------------------------------------------------------------------------
  {
    name: "lira.ask_supervisor",
    description:
      "Asks Lira a question as a crew supervisor in the worker app; it answers about their own crew and stores no text.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: askSupervisorLiraSchema,
    changes: "one",
    action: at("lira/supervisor/actions", "askSupervisorLiraAction"),
    agent: false,
    agentNote: "The sheet's own question box: Lira never calls itself.",
  },
  {
    name: "lira.confirm_supervisor_card",
    description:
      "Confirms a supervisor's Lira card: runs its stored change once, as the supervisor, through the worker app's action.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: confirmSupervisorCardSchema,
    changes: "one",
    action: at("lira/supervisor/actions", "confirmSupervisorCardAction"),
    agent: false,
    agentNote:
      "Only the supervisor's click on the card confirms it: Lira never confirms its own card.",
  },
  // Slice 9.7: worker Lira's Ask box and the Confirm button on a worker's own card.
  {
    name: "lira.ask_worker",
    description:
      "Asks Lira a question as a worker about their own record in the worker app; it stores no text.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: askSupervisorLiraSchema,
    changes: "one",
    action: at("lira/worker/actions", "askWorkerLiraAction"),
    agent: false,
    agentNote: "The Ask box itself: Lira never calls itself.",
  },
  {
    name: "lira.confirm_worker_card",
    description:
      "Confirms a worker's own Lira card: sends their leave request or day dispute once, as the worker.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: confirmLiraCardSchema,
    changes: "one",
    action: at("lira/worker/actions", "confirmWorkerCardAction"),
    agent: false,
    agentNote: "Only the worker's click on the card confirms it: Lira never confirms its own card.",
  },
  {
    name: "crew_team.approve_day",
    description:
      "Lets a worker-supervisor approve one of their crew's timesheet days from the worker app. Never their own day.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: approveLineSchema,
    changes: "many",
    action: at("workforce/crew-team-actions", "approveCrewDayAction"),
    agent: false,
    agentNote: APPROVE_TIMESHEET,
  },
  {
    name: "crew_team.reject_day",
    description:
      "Lets a worker-supervisor reject one of their crew's timesheet days with a reason; the worker is told.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: rejectLineSchema,
    changes: "one",
    action: at("workforce/crew-team-actions", "rejectCrewDayAction"),
    preview: previewRejectDay,
    // Slice L2.21 S.2: a crew supervisor's Lira card (LIRA_DECISION_CARDS), with their reason on
    // the card; the supervisor confirms it themselves. Managers' Lira never offers it.
    agent: true,
  },
  {
    name: "crew_team.decide_leave",
    description:
      "Lets a worker-supervisor approve or decline step 1 of a crew member's leave from the worker app; HR decides next.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: decideLeaveSchema,
    changes: "many",
    action: at("workforce/crew-team-actions", "decideCrewLeaveAction"),
    preview: previewDecideLeave,
    // Slice L2.21 S.2: step 1 only, as a crew supervisor's Lira card (LIRA_DECISION_CARDS); HR
    // decides step 2 on the screen. Managers' Lira never offers it.
    agent: true,
  },
  {
    name: "crew_team.approve_days",
    description:
      "Approves a supervisor's crew days, one at a time, leaving disputed, needs-review, running, no-location and outside days.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: approveDaysSchema,
    changes: "many",
    action: at("lira/supervisor/actions", "approveCrewDaysAction"),
    preview: previewApproveDays,
    // Slice L2.21 S.2: only as a crew supervisor's Lira card, which shows every day first; the
    // direct action refuses. The single-day crew_team.approve_day stays with the screen.
    agent: true,
  },
  // -------------------------------------------------------------------------
  // Worker pay estimate (payroll/pay-estimate.ts, slice PE.1)
  // -------------------------------------------------------------------------
  {
    name: "me.pay_estimate",
    description:
      "Shows a worker their own pay so far this cycle, worked out by the payroll engine from approved days.",
    kind: "read",
    audience: "worker",
    roles: [],
    input: null,
    changes: "none",
    action: null,
    // Slice 9.7: worker Lira reads it for the worker asking, from their own session.
    read: (ctx) => readMyPayEstimate(ctx),
    agent: true,
  },
  // -------------------------------------------------------------------------
  // Worker Lira's own-record reads (lira/worker/reads.ts, slice 9.7; docs/PHASE_9.md "What 9.7
  // built"): the worker's own record only, from their session; never another worker's.
  // -------------------------------------------------------------------------
  {
    name: "me.shifts",
    description:
      "A worker reads their own published shifts for up to 31 days: date, hours, post and site.",
    kind: "read",
    audience: "worker",
    roles: [],
    input: myShiftsLiraInput,
    changes: "none",
    action: null,
    read: (ctx, input) => readMyShifts(ctx, myShiftsLiraInput.parse(input)),
    agent: true,
  },
  {
    name: "me.hours",
    description:
      "A worker reads their own days in a pay period: status, clock-in and out, worked time and flags.",
    kind: "read",
    audience: "worker",
    roles: [],
    input: myHoursLiraInput,
    changes: "none",
    action: null,
    read: (ctx, input) => readMyHours(ctx, myHoursLiraInput.parse(input)),
    agent: true,
  },
  {
    name: "me.leave_balance",
    description:
      "A worker reads their own leave balances, the leave types they can ask for and their requests.",
    kind: "read",
    audience: "worker",
    roles: [],
    input: null,
    changes: "none",
    action: null,
    read: (ctx) => readMyLeaveBalance(ctx),
    agent: true,
  },
  {
    name: "me.payslip_explain",
    description:
      "A worker reads one of their own released payslips with its lines and stored calculation steps.",
    kind: "read",
    audience: "worker",
    roles: [],
    input: myPayslipLiraInput,
    changes: "none",
    action: null,
    read: (ctx, input) => readMyPayslipExplain(ctx, myPayslipLiraInput.parse(input)),
    agent: true,
  },
  {
    name: "me.inbox_count",
    description: "A worker reads how many messages in their own inbox are unread.",
    kind: "read",
    audience: "worker",
    roles: [],
    input: null,
    changes: "none",
    action: null,
    read: (ctx) => readMyInboxCount(ctx),
    agent: true,
  },
  // -------------------------------------------------------------------------
  // Revenue Layer (revenue/labour-cost.ts, slice 7.0; docs/PHASE_7.md "What 7.0 built")
  // -------------------------------------------------------------------------
  {
    name: "revenue.labour_cost",
    description:
      "Loaded labour cost per worker, site, contract and month: actual from released payslips, else the engine's estimate.",
    kind: "read",
    audience: "manager",
    roles: LABOUR_COST_READERS,
    input: labourCostInput,
    changes: "none",
    action: null,
    read: async (ctx, input) =>
      labourCostForRead(
        await loadLabourCost(ctx.supabase, ctx.organisationId, labourCostInput.parse(input)),
      ),
    agent: false,
    agentNote:
      "Lira reads margins in slice 7.6 (revenue.margins), with the screens' pay rules. Until then no tool.",
  },
  // Costs (revenue/cost-actions.ts, slice 7.1; docs/PHASE_7.md "What 7.1 built")
  {
    name: "costs.lines",
    description:
      "What each logged cost comes to in each month of a range of up to 12 months, reversals netted.",
    kind: "read",
    audience: "manager",
    roles: COST_READERS,
    input: costLinesInput,
    changes: "none",
    action: null,
    read: async (ctx, input) =>
      costLinesForRead(
        await loadCostLines(ctx.supabase, ctx.organisationId, costLinesInput.parse(input)),
      ),
    agent: false,
    agentNote: COSTS_LATER,
  },
  {
    name: "costs.start_evidence_upload",
    description: "Starts the upload of a receipt or invoice for a cost being logged.",
    kind: "write",
    audience: "manager",
    ...fromSpec(startCostEvidenceSpec),
    changes: "none",
    action: at("revenue/cost-actions", "startCostEvidenceAction"),
    agent: false,
    agentNote: COSTS_LATER,
  },
  {
    name: "costs.log",
    description:
      "Logs a cost: one-off, every month or spread over months, tagged to a site, contract, client, person or overhead.",
    kind: "money",
    audience: "manager",
    ...fromSpec(logCostSpec),
    changes: "one",
    action: at("revenue/cost-actions", "logCostAction"),
    preview: previewLogCost,
    agent: true,
  },
  {
    name: "costs.reverse",
    description:
      "Reverses a logged cost with a reason, as a new row that nets every month to zero.",
    kind: "money",
    audience: "manager",
    ...fromSpec(reverseCostSpec),
    changes: "one",
    action: at("revenue/cost-actions", "reverseCostAction"),
    agent: false,
    agentNote:
      "Reversing a cost stays on the screen; Lira's costs.log card (slice 7.6) never edits or reverses a cost.",
  },
  {
    name: "costs.save_category",
    description: "Adds a cost category, or renames, archives or restores one.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveCostCategorySpec),
    changes: "one",
    action: at("revenue/cost-actions", "saveCostCategoryAction"),
    agent: false,
    agentNote: "Cost categories are set up on the Costs page.",
  },
  {
    name: "costs.seed_categories",
    description:
      "Adds the suggested cost categories for the company's industry that it doesn't have yet.",
    kind: "write",
    audience: "manager",
    ...fromSpec(seedCostCategoriesSpec),
    changes: "many",
    action: at("revenue/cost-actions", "seedCostCategoriesAction"),
    agent: false,
    agentNote: "Cost categories are set up on the Costs page.",
  },
  // Overhead (revenue/overhead-actions.ts, slice 7.3; docs/PHASE_7.md "What 7.3 built")
  {
    name: "overhead.shares",
    description:
      "Each month's overhead (costs, and office pay for roles that see pay) shared across client sites.",
    kind: "read",
    audience: "manager",
    roles: OVERHEAD_READERS,
    input: overheadInput,
    changes: "none",
    action: null,
    read: async (ctx, input) => {
      const access = ctx.viewer ? viewerAccess(ctx.viewer) : null;
      return overheadForRead(
        await loadOverhead(ctx.supabase, ctx.organisationId, overheadInput.parse(input), {
          costs: access !== null && hasAnyPack(access, COST_READERS) && canSeeArea(access, "costs"),
          pay: viewerSeesPay(ctx.viewer),
          materials: access !== null && marginsSeen(access).materials,
        }),
      );
    },
    agent: false,
    agentNote:
      "Lira reads margins with the overhead share in slice 7.6 (revenue.margins). Until then no tool.",
  },
  // Margins (revenue/margins.ts, slice 7.5; docs/PHASE_7.md "What 7.5 built")
  {
    name: "revenue.margins",
    description:
      "One month's revenue, labour, costs, materials, overhead and the three margins by site, client or contract.",
    kind: "read",
    audience: "manager",
    roles: MARGIN_READERS,
    input: revenueMarginsInput,
    changes: "none",
    action: null,
    // Told who is asking (PAY_AWARE_READS): no viewer, nothing seen, every figure "Not shown".
    read: (ctx, input) => revenueMarginsRead(ctx, revenueMarginsInput.parse(input ?? {})),
    agent: true,
  },
  {
    name: "revenue.trend",
    description:
      "Six months of revenue, labour, costs and the three margins for the company, one site or one client.",
    kind: "read",
    audience: "manager",
    roles: MARGIN_READERS,
    input: revenueTrendInput,
    changes: "none",
    action: null,
    read: (ctx, input) => revenueTrendRead(ctx, revenueTrendInput.parse(input ?? {})),
    agent: true,
  },
  {
    name: "revenue.losers",
    description:
      "Sites and clients losing money in a month and why: labour, direct costs and materials, or overhead.",
    kind: "read",
    audience: "manager",
    roles: MARGIN_READERS,
    input: revenueLosersInput,
    changes: "none",
    action: null,
    read: (ctx, input) => revenueLosersRead(ctx, revenueLosersInput.parse(input ?? {})),
    agent: true,
  },
  {
    name: "overhead.set_rule",
    description:
      "Sets how overhead is shared (hours, headcount or revenue) from a month, for the company or a category.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setOverheadRuleSpec),
    changes: "one",
    action: at("revenue/overhead-actions", "setOverheadRuleAction"),
    agent: false,
    agentNote: "Overhead rules are set on Settings, Overhead.",
  },
  // Cost splits (revenue/cost-split-actions.ts, slice 3.11; reports only, never pay)
  {
    name: "revenue.set_cost_split",
    description:
      "Shares a person's labour cost across grants, projects, sites or overhead in reports, from a month.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setCostSplitSpec),
    changes: "one",
    action: at("revenue/cost-split-actions", "setCostSplitAction"),
    agent: false,
    agentNote: "Cost splits are set on the person's Pay tab.",
  },
  {
    name: "revenue.save_cost_grant",
    description: "Adds a company-named grant that a person's cost can be split to.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveCostGrantSpec),
    changes: "one",
    action: at("revenue/cost-split-actions", "saveCostGrantAction"),
    agent: false,
    agentNote: "Grants are added on the person's Pay tab.",
  },
  {
    name: "costs.evidence_link",
    description: "Opens a cost's receipt or invoice for 60 seconds, and audits it.",
    kind: "read",
    audience: "manager",
    roles: COST_READERS,
    input: null,
    changes: "none",
    action: at("revenue/cost-actions", "costEvidenceLinkAction"),
    agent: false,
    agentNote: COSTS_LATER,
  },
  // -------------------------------------------------------------------------
  // Materials store (materials/stock-actions.ts, slice 7.2; docs/PHASE_7.md "What 7.2 built")
  // -------------------------------------------------------------------------
  {
    name: "stores.on_hand",
    description:
      "What each store holds of each item and its value at weighted-average cost, from the stock ledger.",
    kind: "read",
    audience: "manager",
    roles: STOCK_MOVERS,
    input: null,
    changes: "none",
    action: null,
    read: async (ctx) => onHandForRead(await loadOnHand(ctx.supabase, ctx.organisationId)),
    agent: false,
    agentNote: STOCK_LATER,
  },
  {
    name: "stores.save",
    description:
      "Adds a store at a site or office, or renames, moves, archives or gives it a keeper.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveStoreSpec),
    changes: "one",
    action: at("materials/stock-actions", "saveStoreAction"),
    agent: false,
    agentNote: "Stores and their keepers are set up on the Stores page.",
  },
  {
    name: "stores.save_item",
    description:
      "Adds a stock item, or changes its unit, reorder level, equipment flag or cost category, or archives it.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveItemSpec),
    changes: "one",
    action: at("materials/stock-actions", "saveItemAction"),
    agent: false,
    agentNote: "Stock items are set up on the Stores page.",
  },
  {
    name: "stores.seed_items",
    description:
      "Adds the suggested stock items for the company's industry that it doesn't have yet.",
    kind: "write",
    audience: "manager",
    ...fromSpec(seedItemsSpec),
    changes: "many",
    action: at("materials/stock-actions", "seedItemsAction"),
    agent: false,
    agentNote: "Stock items are set up on the Stores page.",
  },
  {
    name: "stores.record_movement",
    description:
      "Records a purchase, issue, return, transfer, adjustment or write-off, at weighted-average cost.",
    kind: "money",
    audience: "manager",
    ...fromSpec(recordMovementSpec),
    changes: "one",
    action: at("materials/stock-actions", "recordMovementAction"),
    agent: false,
    agentNote: STOCK_LATER,
  },
  {
    name: "stock.issue",
    description:
      "Issues one item from a store to a site at the store's weighted-average cost, never below what is on hand.",
    kind: "money",
    audience: "manager",
    ...fromSpec(recordMovementSpec),
    changes: "one",
    // Lira's card only (src/server/lira/revenue-cards.ts); the screen's form is stores.record_movement.
    action: at("lira/revenue-actions", "liraIssueStockAction"),
    preview: previewIssueStock,
    agent: true,
  },
  {
    name: "stock.low",
    description:
      "Items at or below their reorder level in each store, out of stock first, in quantities only.",
    kind: "read",
    audience: "manager",
    roles: STOCK_MOVERS,
    input: null,
    changes: "none",
    action: null,
    read: (ctx) => stockLowRead(ctx),
    agent: true,
  },
  {
    name: "stores.post_count",
    description:
      "Posts a stock count of a store; each difference becomes an adjustment at weighted-average cost.",
    kind: "money",
    audience: "manager",
    ...fromSpec(postCountSpec),
    changes: "many",
    action: at("materials/stock-actions", "postCountAction"),
    agent: false,
    agentNote: "Stock counts are posted on the Stores page.",
  },
  // -------------------------------------------------------------------------
  // Phase sign-off and milestones (projects/review-actions.ts, slice 8.5; docs/PHASE_8.md
  // "What 8.5 built")
  // -------------------------------------------------------------------------
  // Slice PJ.S (docs/PHASE_8.md "What PJ.S built"): the company's project tools, and "Mark done
  // and bill" on a Simple project (one person; the stage's amount goes to Ready to bill once).
  {
    name: "company.set_project_tools",
    description: "Sets the company's project tools to Simple or Advanced (owner or super admin).",
    kind: "write",
    audience: "manager",
    ...fromSpec(setProjectToolsSpec),
    changes: "one",
    action: at("projects/simple-actions", "setProjectToolsAction"),
    agent: false,
    agentNote: "Project tools are changed in Settings by an owner or a super admin.",
  },
  // Slice 11.8: Simple or Full for the whole company (menu, Home, Settings and Lira's links only).
  {
    name: "company.set_app_mode",
    description:
      "Sets the company to Keep it simple or Show everything (owner or super admin). It deletes nothing.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setAppModeSpec),
    changes: "one",
    action: at("identity/app-mode-actions", "setAppModeAction"),
    agent: false,
    agentNote:
      "Simple or Full is changed in Settings, App and features by an owner or a super admin.",
  },
  // Slice 12.5: what the company calls its premises and its people, from fixed lists.
  {
    name: "company.set_words",
    description:
      "Sets what the company calls its premises and its people (owner or admin). It changes how screens read and nothing else.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setCompanyWordsSpec),
    changes: "one",
    action: at("identity/company-words-actions", "setCompanyWordsAction"),
    agent: false,
    agentNote:
      "The company's words are changed in Settings, App and features by an owner or an admin.",
  },
  {
    name: "projects.mark_stage_done",
    description:
      "Marks a Simple project's stage done in one step; its amount goes to Ready to bill once.",
    kind: "money",
    audience: "manager",
    ...fromSpec(markStageDoneSpec),
    changes: "one",
    action: at("projects/simple-actions", "markStageDoneAction"),
    agent: false,
    agentNote: PROJECT_MILESTONE_PERSON,
  },
  {
    name: "projects.quick_add_task",
    description: "Adds a task to a project from its list or board with just a title.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveTaskSpec),
    changes: "one",
    action: at("projects/simple-actions", "quickAddTaskAction"),
    agent: false,
    agentNote: "Lira adds tasks through its plan card (projects.plan).",
  },
  {
    name: "projects.quick_task_status",
    description: "Changes a task's status in place on the project's list, board or task panel.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setTaskStatusSpec),
    changes: "one",
    action: at("projects/simple-actions", "quickTaskStatusAction"),
    agent: false,
    agentNote: "A task's status is moved on screen by its runner or assignee.",
  },
  {
    name: "projects.quick_save_task",
    description: "Saves a task's assignee, due date, title or description from the task panel.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveTaskSpec),
    changes: "one",
    action: at("projects/simple-actions", "quickSaveTaskAction"),
    agent: false,
    agentNote: "Task edits stay on screen.",
  },
  {
    name: "projects.add_stage",
    description:
      "Adds a stage to a project and, when it bills, the amount a person enters, together.",
    kind: "money",
    audience: "manager",
    ...fromSpec(addStageSpec),
    changes: "one",
    action: at("projects/simple-actions", "addStageAction"),
    agent: false,
    agentNote: PROJECT_MILESTONE_PERSON,
  },
  {
    name: "projects.set_milestone",
    description:
      "Sets a project phase's milestone (amount before VAT, what it pays for, WHT), or its next version.",
    kind: "money",
    audience: "manager",
    ...fromSpec(setMilestoneSpec),
    changes: "one",
    action: at("projects/review-actions", "setMilestoneAction"),
    agent: false,
    agentNote: PROJECT_MILESTONE_PERSON,
  },
  {
    name: "projects.remove_milestone",
    description: "Removes a project phase's milestone, with a reason; its versions stay.",
    kind: "money",
    audience: "manager",
    ...fromSpec(removeMilestoneSpec),
    changes: "one",
    action: at("projects/review-actions", "removeMilestoneAction"),
    agent: false,
    agentNote: PROJECT_MILESTONE_PERSON,
  },
  {
    name: "projects.request_review",
    description: "Asks for a project phase to be signed off, with what was handed over.",
    kind: "write",
    audience: "manager",
    ...fromSpec(requestReviewSpec),
    changes: "one",
    action: at("projects/review-actions", "requestReviewAction"),
    agent: false,
    agentNote: PROJECT_MILESTONE_PERSON,
  },
  {
    name: "projects.decide_review",
    description:
      "Signs off or returns another person's phase review, or withdraws one's own; the milestone goes to Ready to bill.",
    kind: "money",
    audience: "manager",
    ...fromSpec(decideReviewSpec),
    changes: "one",
    action: at("projects/review-actions", "decideReviewAction"),
    agent: false,
    agentNote: PROJECT_MILESTONE_PERSON,
  },
  {
    name: "projects.stop_milestone_billing",
    description:
      "Keeps a signed-off milestone whose invoice line was credited in full off every later invoice, with a reason.",
    kind: "money",
    audience: "manager",
    ...fromSpec(stopMilestoneBillingSpec),
    changes: "one",
    action: at("projects/review-actions", "stopMilestoneBillingAction"),
    agent: false,
    agentNote: PROJECT_MILESTONE_PERSON,
  },
  {
    name: "projects.issue_review_link",
    description:
      "Makes the client's accept link for a waiting phase review (14 days, single use, replaces the last).",
    kind: "write",
    audience: "manager",
    ...fromSpec(issueReviewLinkSpec),
    changes: "one",
    action: at("projects/review-actions", "issueReviewLinkAction"),
    agent: false,
    agentNote: PROJECT_MILESTONE_PERSON,
  },
  {
    name: "projects.accept_review_link",
    description: "Accepts a phase review from the client's link, without signing in.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "one",
    action: at("projects/review-accept-actions", "acceptReviewAction"),
    agent: false,
    agentNote: PROJECT_MILESTONE_PERSON,
  },
  // -------------------------------------------------------------------------
  // Project scope (projects/scope-actions.ts, slice 8.2; docs/PHASE_8.md "What 8.2 built")
  // -------------------------------------------------------------------------
  {
    name: "projects.save_budget_line",
    description:
      "Adds a project budget line (labour, materials or a cost category), or changes one as its next version.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveBudgetLineSpec),
    changes: "one",
    action: at("projects/budget-actions", "saveBudgetLineAction"),
    agent: false,
    agentNote: PROJECT_BUDGET_PERSON,
  },
  {
    name: "projects.remove_budget_line",
    description: "Removes a budget line from a project, with a reason; its versions stay.",
    kind: "write",
    audience: "manager",
    ...fromSpec(removeBudgetLineSpec),
    changes: "one",
    action: at("projects/budget-actions", "removeBudgetLineAction"),
    agent: false,
    agentNote: PROJECT_BUDGET_PERSON,
  },
  {
    name: "projects.decide_budget_line",
    description:
      "Approves or rejects a waiting budget line version someone else entered; only approved versions count in the budget.",
    kind: "write",
    audience: "manager",
    ...fromSpec(decideBudgetLineSpec),
    changes: "one",
    action: at("projects/budget-actions", "decideBudgetLineAction"),
    agent: false,
    agentNote: SECOND_APPROVER,
  },
  {
    name: "projects.set_scope",
    description:
      "Saves a project's first scope statement (deliverables, in and out of scope, acceptance criteria) as version 1.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setProjectScopeSpec),
    changes: "one",
    action: at("projects/scope-actions", "setProjectScopeAction"),
    agent: false,
    agentNote: PROJECTS_LATER,
  },
  {
    name: "projects.raise_scope_change",
    description:
      "Raises a scope change request on a project: what changes, why, the impact and the new statement.",
    kind: "write",
    audience: "manager",
    ...fromSpec(raiseScopeChangeSpec),
    packs: ["projects"],
    changes: "one",
    action: at("projects/scope-actions", "raiseScopeChangeAction"),
    // Slice 8.8 (owner, 11 Dec 2026): Lira drafts the request as a card (src/server/lira/
    // project-cards.ts); a different person decides it on the project page.
    preview: previewScopeChange,
    agent: true,
  },
  {
    name: "projects.decide_scope_change",
    description:
      "Approves or rejects someone else's scope change request on a project, or withdraws one's own.",
    kind: "write",
    audience: "manager",
    ...fromSpec(decideScopeChangeSpec),
    changes: "one",
    action: at("projects/scope-actions", "decideScopeChangeAction"),
    agent: false,
    agentNote: SECOND_APPROVER,
  },
  // -------------------------------------------------------------------------
  // Project KPIs and risks (projects/kpi-actions.ts, slice 8.3; docs/PHASE_8.md "What 8.3 built")
  // -------------------------------------------------------------------------
  {
    name: "projects.save_kpi",
    description:
      "Adds a KPI to a project (name, unit, direction, target, amber threshold) or changes its name, target and threshold.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveKpiSpec),
    changes: "one",
    action: at("projects/kpi-actions", "saveKpiAction"),
    agent: false,
    agentNote: PROJECTS_LATER,
  },
  {
    name: "projects.retire_kpi",
    description: "Retires a project's KPI: it keeps its readings and takes no more.",
    kind: "write",
    audience: "manager",
    ...fromSpec(retireKpiSpec),
    changes: "one",
    action: at("projects/kpi-actions", "retireKpiAction"),
    agent: false,
    agentNote: PROJECTS_LATER,
  },
  {
    name: "projects.record_kpi_reading",
    description:
      "Records a reading of a project's KPI, or corrects an earlier one with a reason; its status comes from the target.",
    kind: "write",
    audience: "manager",
    ...fromSpec(recordReadingSpec),
    changes: "one",
    action: at("projects/kpi-actions", "recordReadingAction"),
    agent: false,
    agentNote: PROJECTS_LATER,
  },
  {
    name: "projects.log_risk",
    description:
      "Logs a risk (likelihood and impact) or an issue (severity) on a project, with an owner and a mitigation.",
    kind: "write",
    audience: "manager",
    ...fromSpec(logRiskSpec),
    changes: "one",
    action: at("projects/kpi-actions", "logRiskAction"),
    agent: false,
    agentNote: PROJECTS_LATER,
  },
  {
    name: "projects.update_risk",
    description:
      "Records a change to a project's risk or issue (status, ratings, owner, mitigation) with the reason, as a new entry.",
    kind: "write",
    audience: "manager",
    ...fromSpec(updateRiskSpec),
    changes: "one",
    action: at("projects/kpi-actions", "updateRiskAction"),
    agent: false,
    agentNote: PROJECTS_LATER,
  },
  // -------------------------------------------------------------------------
  // Projects (projects/actions.ts, slice 8.0; docs/PHASE_8.md "What 8.0 built")
  // -------------------------------------------------------------------------
  {
    name: "projects.create",
    description:
      "Adds a project: physical or digital, for a client or internal, with an optional contract, site, manager and dates.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveProjectSpec),
    changes: "one",
    action: at("projects/actions", "createProjectAction"),
    agent: false,
    agentNote: PROJECTS_LATER,
  },
  {
    name: "projects.update",
    description: "Saves a project's details, dates and status; its client and type never change.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveProjectSpec),
    changes: "one",
    action: at("projects/actions", "updateProjectAction"),
    agent: false,
    agentNote: PROJECTS_LATER,
  },
  {
    name: "projects.set_member",
    description: "Adds a manager of the company to a project, or removes one.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setProjectMemberSpec),
    changes: "one",
    action: at("projects/actions", "setProjectMemberAction"),
    agent: false,
    agentNote: PROJECTS_LATER,
  },
  {
    name: "projects.set_work",
    description:
      "Tags the approved work at a project's site (or under its contract) in a date range to the project, or untags it.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setProjectWorkSpec),
    changes: "many",
    action: at("projects/actions", "setProjectWorkAction"),
    agent: false,
    agentNote: PROJECTS_LATER,
  },
  {
    name: "projects.save_phase",
    description: "Adds a phase to a project's plan, or saves a phase's name, dates and status.",
    kind: "write",
    audience: "manager",
    ...fromSpec(savePhaseSpec),
    changes: "one",
    action: at("projects/task-actions", "savePhaseAction"),
    agent: false,
    agentNote: PROJECTS_LATER,
  },
  {
    name: "projects.move_phase",
    description: "Moves a project phase one place earlier or later.",
    kind: "write",
    audience: "manager",
    ...fromSpec(movePhaseSpec),
    changes: "many",
    action: at("projects/task-actions", "movePhaseAction"),
    agent: false,
    agentNote: PROJECTS_LATER,
  },
  {
    name: "projects.remove_phase",
    description: "Removes a project phase that has no tasks.",
    kind: "write",
    audience: "manager",
    ...fromSpec(removePhaseSpec),
    changes: "one",
    action: at("projects/task-actions", "removePhaseAction"),
    agent: false,
    agentNote: PROJECTS_LATER,
  },
  {
    name: "projects.save_task",
    description:
      "Adds a task to a project, or saves a task's phase, assignee, dates, priority and status.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveTaskSpec),
    changes: "one",
    action: at("projects/task-actions", "saveTaskAction"),
    agent: false,
    agentNote: PROJECTS_LATER,
  },
  {
    name: "projects.set_task_status",
    description:
      "Moves a project task's status: any for a project runner, the person's own task for its assignee.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setTaskStatusSpec),
    changes: "one",
    action: at("projects/task-actions", "setTaskStatusAction"),
    agent: false,
    agentNote: PROJECTS_LATER,
  },
  {
    name: "projects.set_dependency",
    description:
      "Makes a project task wait for another of the same project, or stops it waiting; never in a loop.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setDependencySpec),
    changes: "one",
    action: at("projects/task-actions", "setDependencyAction"),
    agent: false,
    agentNote: PROJECTS_LATER,
  },
  {
    name: "projects.save_checklist_item",
    description: "Adds, renames or removes an item on a project task's checklist.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveChecklistItemSpec),
    changes: "one",
    action: at("projects/task-actions", "saveChecklistItemAction"),
    agent: false,
    agentNote: PROJECTS_LATER,
  },
  {
    name: "projects.tick_checklist_item",
    description: "Ticks or unticks an item on a project task's checklist.",
    kind: "write",
    audience: "manager",
    ...fromSpec(tickChecklistItemSpec),
    changes: "one",
    action: at("projects/task-actions", "tickChecklistItemAction"),
    agent: false,
    agentNote: PROJECTS_LATER,
  },
  {
    name: "projects.apply_template",
    description: "Adds a sector template's phases, tasks and checklists to a project.",
    kind: "write",
    audience: "manager",
    ...fromSpec(applyTemplateSpec),
    changes: "many",
    action: at("projects/task-actions", "applyTemplateAction"),
    agent: false,
    agentNote: PROJECTS_LATER,
  },
  // -------------------------------------------------------------------------
  // Lira's project assistant (slice 8.6; docs/PHASE_8.md "What 8.6 built")
  // -------------------------------------------------------------------------
  {
    name: "projects.plan",
    description:
      "Adds the ticked items of a drafted project plan: scope, phases, tasks, KPIs, readings and risks. No amounts.",
    kind: "write",
    audience: "manager",
    ...fromSpec(projectPlanSpec),
    packs: ["projects"],
    changes: "many",
    // Lira's card only (src/server/lira/project-cards.ts); the project page adds each item with its own form.
    action: at("projects/lira-plan-actions", "liraProjectPlanAction"),
    preview: previewProjectPlan,
    agent: true,
  },
  {
    name: "projects.status",
    description:
      "The projects list, or one project's status: phases, tasks, overdue work, KPI readings, open risks and the scope.",
    kind: "read",
    audience: "manager",
    roles: PROJECT_LIRA_READERS,
    packs: ["projects"],
    input: projectInput,
    changes: "none",
    action: null,
    read: (ctx, input) => projectsStatusRead(ctx, projectInput.parse(input ?? {})),
    agent: true,
  },
  {
    name: "projects.overdue_tasks",
    description:
      "Open project tasks past their deadline, with the phase, days late and who the task is for.",
    kind: "read",
    audience: "manager",
    roles: PROJECT_LIRA_READERS,
    packs: ["projects"],
    input: projectInput,
    changes: "none",
    action: null,
    read: (ctx, input) => projectsOverdueTasksRead(ctx, projectInput.parse(input ?? {})),
    agent: true,
  },
  {
    name: "projects.kpis_off_track",
    description: "Project KPIs whose latest reading is off track or at risk, with the target.",
    kind: "read",
    audience: "manager",
    roles: PROJECT_LIRA_READERS,
    packs: ["projects"],
    input: projectInput,
    changes: "none",
    action: null,
    read: (ctx, input) => projectsKpisOffTrackRead(ctx, projectInput.parse(input ?? {})),
    agent: true,
  },
  {
    name: "projects.budget",
    description:
      "One project's budget versus actual by category; a part the role doesn't see on screen is Not shown.",
    kind: "read",
    audience: "manager",
    roles: PROJECT_LIRA_READERS,
    packs: ["projects"],
    input: projectRequiredInput,
    changes: "none",
    action: null,
    read: (ctx, input) => projectsBudgetRead(ctx, projectRequiredInput.parse(input ?? {})),
    agent: true,
  },
  {
    name: "me.mark_task",
    description: "A worker marks one of their own project tasks done, or not done yet.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: myTaskDoneSchema,
    changes: "one",
    action: at("projects/my-task-actions", "markMyTaskAction"),
    agent: false,
    agentNote: "Worker app only.",
  },
  {
    name: "me.tick_task_checklist",
    description: "A worker ticks or unticks a checklist item on one of their own project tasks.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: myChecklistTickSchema,
    changes: "one",
    action: at("projects/my-task-actions", "tickMyChecklistItemAction"),
    agent: false,
    agentNote: "Worker app only.",
  },
  // -------------------------------------------------------------------------
  // Incidents (workforce/incident-actions.ts, slice L2.17)
  // -------------------------------------------------------------------------
  {
    name: "me.incident_context",
    description:
      "Tells the incident report page who is signed in, their sites, the incident kinds and recent reports.",
    kind: "read",
    audience: "worker",
    roles: [],
    input: null,
    changes: "none",
    action: at("workforce/incident-actions", "incidentReportContextAction"),
    agent: false,
    agentNote: "Worker app only.",
  },
  {
    name: "me.report_incident",
    description:
      "Records a worker's incident report from the phone's queue: site, time, kind, severity and what happened.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: reportIncidentSchema,
    changes: "one",
    action: at("workforce/incident-actions", "reportIncidentAction"),
    agent: false,
    agentNote: "A report is the worker's own, made on their phone.",
  },
  {
    name: "me.incident_photo",
    description:
      "Adds one photo to an incident report the worker just sent, from the phone's queue.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: uploadIncidentPhotoSchema,
    changes: "one",
    action: at("workforce/incident-actions", "uploadIncidentPhotoAction"),
    agent: false,
    agentNote: "A photo is the worker's own, taken on their phone.",
  },
  {
    name: "me.incident_photo_consent",
    description:
      "The worker acknowledges the incident photo notice before adding their first photo.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: z.object({}),
    changes: "one",
    action: at("workforce/incident-actions", "acceptIncidentPhotoConsentAction"),
    agent: false,
    agentNote: "Reading a notice is the worker's own act, never an agent's.",
  },
  {
    name: "me.incident_photo_link",
    description:
      "Opens a photo of a worker's incident report for 60 seconds, for the crew supervisor at that site.",
    kind: "read",
    audience: "worker",
    roles: [],
    input: incidentPhotoLinkSchema,
    changes: "none",
    action: at("workforce/incident-actions", "workerIncidentPhotoLinkAction"),
    agent: false,
    agentNote: "Worker app only; photos never reach Lira.",
  },
  {
    name: "incidents.summary",
    description:
      "Counts incidents over 1 to 31 days (default 7) by kind, severity and site, and the latest open or high ones.",
    kind: "read",
    audience: "manager",
    roles: INCIDENT_READERS,
    input: incidentsSummaryInput,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }, input) =>
      loadIncidentSummary(supabase, organisationId, incidentsSummaryInput.parse(input ?? {})),
    agent: true,
  },
  {
    name: "incidents.log",
    description:
      "Logs an incident at a site or office: when, kind, severity, a title and what happened. Not shared.",
    kind: "write",
    audience: "manager",
    ...fromSpec(logIncidentSpec),
    changes: "one",
    // Only Lira's card writes through this name; the direct action refuses (lira/incident-actions).
    action: at("lira/incident-actions", "liraLogIncidentAction"),
    preview: previewLogIncident,
    agent: true,
  },
  {
    name: "incidents.log_screen",
    description: "Logs an incident from the Incidents page's form.",
    kind: "write",
    audience: "manager",
    ...fromSpec(logIncidentSpec),
    changes: "one",
    action: at("workforce/incident-actions", "logIncidentAction"),
    preview: previewLogIncident,
    agent: false,
    agentNote:
      "The Incidents page's form. Lira logs with incidents.log, a card that runs the same spec after finding the site and kind by name.",
  },
  {
    name: "incidents.add_note",
    description:
      "Adds a note, a correction, a close or reopen, or shares or unshares an incident with its client.",
    kind: "write",
    audience: "manager",
    ...fromSpec(addIncidentNoteSpec),
    changes: "one",
    action: at("workforce/incident-actions", "addIncidentNoteAction"),
    agent: false,
    agentNote:
      "Notes, corrections, closing and sharing stay on the incident's page, where the person reads the worker's report first; the report's words never reach Lira (Claude default under the owner's delegation, 4 Dec 2026).",
  },
  {
    name: "incidents.add_kind",
    description: "Adds an incident kind on the Incidents page.",
    kind: "write",
    audience: "manager",
    ...fromSpec(addIncidentKindSpec),
    changes: "one",
    action: at("workforce/incident-actions", "addIncidentKindAction"),
    agent: false,
    agentNote: "Company set-up, on screen only.",
  },
  {
    name: "incidents.update_kind",
    description: "Renames, archives or restores an incident kind on the Incidents page.",
    kind: "write",
    audience: "manager",
    ...fromSpec(updateIncidentKindSpec),
    changes: "one",
    action: at("workforce/incident-actions", "updateIncidentKindAction"),
    agent: false,
    agentNote: "Company set-up, on screen only.",
  },
  {
    name: "incidents.photo_link",
    description: "Opens an incident photo for 60 seconds, for a manager who reads the incident.",
    kind: "read",
    audience: "manager",
    roles: INCIDENT_READERS,
    input: incidentPhotoLinkSchema,
    changes: "none",
    action: at("workforce/incident-actions", "incidentPhotoLinkAction"),
    agent: false,
    agentNote: "Photos are shown on the incident's page only, never to the model.",
  },
  // -------------------------------------------------------------------------
  // Patrol checkpoint scans (workforce/checkpoint-scan-actions.ts, slice 3.8)
  // -------------------------------------------------------------------------
  {
    name: "me.checkpoint_scan_context",
    description:
      "Tells the checkpoint scan page who is signed in and whether they may scan (Shifts on, location agreed).",
    kind: "read",
    audience: "worker",
    roles: [],
    input: null,
    changes: "none",
    action: at("workforce/checkpoint-scan-actions", "checkpointScanContextAction"),
    agent: false,
    agentNote: "Worker app only.",
  },
  {
    name: "me.record_checkpoint_scan",
    description:
      "Records a patrol guard's checkpoint scan from the phone's queue: the checkpoint, the shift, the time and the site check.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: recordCheckpointScanSchema,
    changes: "one",
    action: at("workforce/checkpoint-scan-actions", "recordCheckpointScanAction"),
    agent: false,
    agentNote: "A scan is the worker's own, made with their phone at the checkpoint.",
  },
  {
    name: "patrols.day",
    description:
      "Lists one site's checkpoint scans on a day: who scanned each checkpoint and when, and which were not scanned.",
    kind: "read",
    audience: "manager",
    roles: PATROL_READERS,
    input: patrolDayInput,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }, input) => {
      const { siteId, day } = patrolDayInput.parse(input);
      const { timeZone, today } = await loadPatrolSettings(supabase, organisationId);
      return loadPatrolDay(supabase, organisationId, siteId, day ?? today, timeZone);
    },
    agent: true,
  },
  {
    name: "patrols.today_summary",
    description:
      "Counts today's checkpoint scans per site, how many checkpoints were scanned and how many scans need a look.",
    kind: "read",
    audience: "manager",
    roles: PATROL_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => loadPatrolSummary(supabase, organisationId),
    agent: true,
  },
  // -------------------------------------------------------------------------
  // Probation (slice L2.18; preset A, confirm with an adviser)
  // -------------------------------------------------------------------------
  {
    name: "probation.due",
    description:
      "Lists probations due for a decision in a window or month, and every overdue one, with up to 30 names and dates.",
    kind: "read",
    audience: "manager",
    // Owner and HR, who decide (security review L4); admins read probations on screen only.
    roles: PROBATION_DECIDERS,
    input: probationDueInput,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }, input) =>
      loadProbationDue(supabase, organisationId, probationDueInput.parse(input ?? {})),
    agent: true,
  },
  {
    name: "probation.confirm",
    description: "Confirms one employee after probation, with an optional note.",
    kind: "write",
    audience: "manager",
    ...fromSpec(confirmProbationSpec),
    changes: "one",
    action: at("people/probation-actions", "confirmProbationAction"),
    preview: previewConfirmProbation,
    agent: true,
  },
  {
    name: "probation.end_employment",
    description:
      "Ends an employee's employment during probation, with a reason, and records the decision.",
    kind: "write",
    audience: "manager",
    ...fromSpec(endProbationSpec),
    changes: "many",
    action: at("people/probation-actions", "endProbationAction"),
    agent: false,
    agentNote:
      "Owner's plan for L2.18: Lira never proposes ending employment; it stays a person's action on the employee's page.",
  },
  {
    name: "settings.document_style",
    description:
      "Sets the company's PDF style (Classic, Bold header or Modern minimal) and its Main, Accent and Soft colours.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setDocumentStyleSpec),
    changes: "one",
    action: at("pdf/document-style-actions", "setDocumentStyleAction"),
    agent: false,
    agentNote:
      "How every company PDF looks is the owner's choice on Settings > Documents and PDFs, never a Lira card (owner, 17 Dec 2026; slice PDF.1).",
  },
  {
    name: "probation.set_policy",
    description:
      "Sets the company's probation preset (3 months or none) from a date, as a dated version.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setProbationPolicySpec),
    changes: "many",
    action: at("people/probation-actions", "setProbationPolicyAction"),
    agent: false,
    agentNote:
      "The preset waits for an employment lawyer and changes every new employee's probation, so it stays on Settings > Probation (Claude default under the owner's delegation, 4 Dec 2026).",
  },
  {
    name: "offboarding.set_policy",
    description:
      "Sets the company's notice during probation (offboarding preset A) from a date, as a dated version.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setOffboardingPolicySpec),
    changes: "many",
    action: at("people/offboarding-actions", "setOffboardingPolicyAction"),
    agent: false,
    agentNote:
      "The notice during probation changes every leaver's pre-filled notice, so it stays on Settings > Leavers (Claude default under the owner's delegation, 5 Dec 2026).",
  },
  // -------------------------------------------------------------------------
  // Certificates and licences (slice L2.16)
  // -------------------------------------------------------------------------
  {
    name: "credentials.expiring",
    description:
      "Lists certificates expired or expiring in a window, with counts per type and site and up to 30 names and expiry dates.",
    kind: "read",
    audience: "manager",
    roles: CERTIFICATE_EDITORS,
    input: credentialsExpiringInput,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }, input) =>
      loadExpiringForLira(supabase, organisationId, credentialsExpiringInput.parse(input)),
    agent: true,
  },
  // Slice 2.1, staff documents (docs/PHASE_12_WAVE_2.md "What 2.1 built"): one read, no card.
  {
    name: "documents.missing_or_expiring",
    description:
      "Lists people missing a document they must have, or whose document has expired or soon will, with the type and date.",
    kind: "read",
    audience: "manager",
    roles: STAFF_DOCUMENT_MANAGERS,
    input: documentsInput,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }, input) =>
      loadDocumentsForLira(supabase, organisationId, documentsInput.parse(input)),
    agent: true,
  },
  {
    name: "documents.start_upload",
    description: "Prepare the upload of a document for a person's file.",
    kind: "write",
    audience: "manager",
    ...fromSpec(startDocumentUploadSpec),
    changes: "none",
    action: at("people/staff-document-actions", "startStaffDocumentUploadAction"),
    agent: false,
    agentNote: STAFF_DOCUMENTS,
  },
  {
    name: "documents.add",
    description: "Add an uploaded document to a person's file.",
    kind: "write",
    audience: "manager",
    ...fromSpec(addDocumentSpec),
    changes: "one",
    action: at("people/staff-document-actions", "addStaffDocumentAction"),
    agent: false,
    agentNote: STAFF_DOCUMENTS,
  },
  {
    name: "documents.check",
    description: "Accept or turn down a document a person sent.",
    kind: "write",
    audience: "manager",
    ...fromSpec(checkDocumentSpec),
    changes: "one",
    action: at("people/staff-document-actions", "checkStaffDocumentAction"),
    agent: false,
    agentNote: STAFF_DOCUMENTS,
  },
  {
    name: "documents.correct",
    description: "Correct a document on the wrong person, or with the wrong type or dates.",
    kind: "write",
    audience: "manager",
    ...fromSpec(correctDocumentSpec),
    changes: "one",
    action: at("people/staff-document-actions", "correctStaffDocumentAction"),
    agent: false,
    agentNote: STAFF_DOCUMENTS,
  },
  {
    name: "documents.request",
    description: "Ask people to send a document.",
    kind: "write",
    audience: "manager",
    ...fromSpec(requestDocumentsSpec),
    changes: "many",
    action: at("people/staff-document-actions", "requestStaffDocumentsAction"),
    agent: false,
    agentNote: STAFF_DOCUMENTS,
  },
  {
    name: "documents.cancel_request",
    description: "Stop asking a person for a document.",
    kind: "write",
    audience: "manager",
    ...fromSpec(cancelDocumentRequestSpec),
    changes: "one",
    action: at("people/staff-document-actions", "cancelStaffDocumentRequestAction"),
    agent: false,
    agentNote: STAFF_DOCUMENTS,
  },
  {
    name: "documents.open",
    description: "Open one document, recorded in the change log.",
    kind: "write",
    audience: "manager",
    ...fromSpec(openDocumentSpec),
    changes: "one",
    action: at("people/staff-document-actions", "openStaffDocumentAction"),
    agent: false,
    agentNote: STAFF_DOCUMENTS,
  },
  {
    name: "documents.find_person",
    description: "Find the person a wrong upload belongs to.",
    kind: "read",
    audience: "manager",
    ...fromSpec(findDocumentPersonSpec),
    changes: "none",
    action: at("people/staff-document-actions", "findDocumentPersonAction"),
    agent: false,
    agentNote: STAFF_DOCUMENTS,
  },
  {
    name: "documents.save_type",
    description: "Add or change a document type and who opens it.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveDocumentTypeSpec),
    changes: "one",
    action: at("people/staff-document-actions", "saveDocumentTypeAction"),
    agent: false,
    agentNote: STAFF_DOCUMENTS,
  },
  {
    name: "documents.archive_type",
    description: "Archive a document type or bring it back.",
    kind: "write",
    audience: "manager",
    ...fromSpec(archiveDocumentTypeSpec),
    changes: "one",
    action: at("people/staff-document-actions", "archiveDocumentTypeAction"),
    agent: false,
    agentNote: STAFF_DOCUMENTS,
  },
  {
    name: "me.start_document_upload",
    description: "Prepare the upload of a document the person was asked for.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: startDocumentUploadSchema,
    changes: "none",
    action: at("people/own-document-actions", "startOwnDocumentUploadAction"),
    agent: false,
    agentNote: STAFF_DOCUMENTS,
  },
  {
    name: "me.add_document",
    description: "Send a document the company asked for; somebody else checks it.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: addDocumentSchema,
    changes: "one",
    action: at("people/own-document-actions", "addOwnDocumentAction"),
    agent: false,
    agentNote: STAFF_DOCUMENTS,
  },
  {
    name: "me.open_document",
    description: "Open one of the person's own documents.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: openDocumentSchema,
    changes: "none",
    action: at("people/own-document-actions", "openOwnDocumentAction"),
    agent: false,
    agentNote: STAFF_DOCUMENTS,
  },
  // Slice 2.3, checklists (docs/PHASE_12_WAVE_2.md "What 2.3 built"): one read and one card for one task.
  {
    name: "checklists.left",
    description:
      "Lists what is left to do for people joining or leaving: each person's open tasks, whose they are and when they are due.",
    kind: "read",
    audience: "manager",
    roles: CHECKLIST_READERS,
    input: checklistsLeftInput,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }, input) =>
      loadChecklistsLeftForLira(supabase, organisationId, checklistsLeftInput.parse(input)),
    agent: true,
  },
  {
    name: "checklists.mark",
    description:
      "Ticks one task on one person's joiner or leaver list, or says it doesn't apply and why. Not a task the app ticks itself.",
    kind: "write",
    audience: "manager",
    ...fromSpec(markChecklistTaskSpec),
    changes: "one",
    // Only Lira's card writes through this name; the direct action refuses (lira/checklist-actions).
    action: at("lira/checklist-actions", "liraMarkChecklistTaskAction"),
    preview: previewMarkChecklistTask,
    agent: true,
  },
  {
    name: "checklists.mark_on_screen",
    description: "Tick a task, take a tick back, skip one or put it back, on screen.",
    kind: "write",
    audience: "manager",
    ...fromSpec(markChecklistTaskSpec),
    changes: "one",
    action: at("people/checklist-actions", "markChecklistTaskAction"),
    agent: false,
    agentNote: CHECKLISTS_NOTE,
  },
  {
    name: "checklists.start",
    description: "Start a joiner or leaver list for somebody by hand.",
    kind: "write",
    audience: "manager",
    ...fromSpec(startChecklistSpec),
    changes: "one",
    action: at("people/checklist-actions", "startChecklistAction"),
    agent: false,
    agentNote: CHECKLISTS_NOTE,
  },
  {
    name: "checklists.stop",
    description: "Stop somebody's list, with a reason.",
    kind: "write",
    audience: "manager",
    ...fromSpec(stopChecklistSpec),
    changes: "one",
    action: at("people/checklist-actions", "stopChecklistAction"),
    agent: false,
    agentNote: CHECKLISTS_NOTE,
  },
  {
    name: "checklists.save_template",
    description: "Write a joiner or leaver list, or change it for new lists.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveChecklistTemplateSpec),
    changes: "one",
    action: at("people/checklist-actions", "saveChecklistTemplateAction"),
    agent: false,
    agentNote: CHECKLISTS_NOTE,
  },
  {
    name: "checklists.archive_template",
    description: "Archive a joiner or leaver list, or bring it back.",
    kind: "write",
    audience: "manager",
    ...fromSpec(archiveChecklistTemplateSpec),
    changes: "one",
    action: at("people/checklist-actions", "archiveChecklistTemplateAction"),
    agent: false,
    agentNote: CHECKLISTS_NOTE,
  },
  {
    name: "me.mark_checklist_task",
    description: "Tick one of one's own tasks as a new starter, or take one's own tick back.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: z.object({ taskId: z.uuid() }),
    changes: "one",
    action: at("people/own-checklist-actions", "markOwnTaskAction"),
    agent: false,
    agentNote: CHECKLISTS_NOTE,
  },
  // Slice 2.2a, letters (docs/PHASE_12_WAVE_2.md "What 2.2a built"): one read and one reminder card.
  {
    name: "letters.unanswered",
    description:
      "Lists people who haven't signed or read a letter or policy sent to them yet, with the letter's name and the date.",
    kind: "read",
    audience: "manager",
    roles: LETTER_MANAGERS,
    input: unansweredInput,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }, input) =>
      loadUnansweredForLira(supabase, organisationId, unansweredInput.parse(input)),
    agent: true,
  },
  {
    name: "letters.remind",
    description:
      "Reminds people who haven't signed or read a letter yet, by the letter's name or theirs, by inbox and email.",
    kind: "write",
    audience: "manager",
    ...fromSpec(remindLettersSpec),
    changes: "many",
    // Only Lira's card writes through this name; the direct action refuses (lira/letter-actions).
    action: at("lira/letter-actions", "liraRemindLettersAction"),
    preview: previewRemindLetters,
    agent: true,
  },
  {
    name: "letters.remind_on_screen",
    description: "Remind people about a letter, from People > Letters.",
    kind: "write",
    audience: "manager",
    ...fromSpec(remindLettersSpec),
    changes: "many",
    action: at("people/letter-actions", "remindLettersAction"),
    preview: previewRemindLetters,
    agent: false,
    agentNote: LETTERS_NOTE,
  },
  {
    name: "offers.preview",
    description: "Fill a job offer in and look at it before it goes.",
    kind: "read",
    audience: "manager",
    ...fromSpec(previewOfferSpec),
    changes: "none",
    action: at("people/offer-actions", "previewOfferAction"),
    agent: false,
    agentNote: OFFERS_NOTE,
  },
  {
    name: "offers.send",
    description: "Send a job offer to somebody who doesn't work here yet, by an emailed link.",
    kind: "write",
    audience: "manager",
    ...fromSpec(sendOfferSpec),
    changes: "one",
    action: at("people/offer-actions", "sendOfferAction"),
    agent: false,
    agentNote: OFFERS_NOTE,
  },
  {
    name: "offers.new_link",
    description: "Send a new link for a job offer that waits.",
    kind: "write",
    audience: "manager",
    ...fromSpec(offerLinkSpec),
    changes: "one",
    action: at("people/offer-actions", "newOfferLinkAction"),
    agent: false,
    agentNote: OFFERS_NOTE,
  },
  {
    name: "offers.withdraw",
    description: "Withdraw a job offer that waits.",
    kind: "write",
    audience: "manager",
    ...fromSpec(withdrawOfferSpec),
    changes: "one",
    action: at("people/offer-actions", "withdrawOfferAction"),
    agent: false,
    agentNote: OFFERS_NOTE,
  },
  {
    name: "offers.close",
    description: "Close an accepted job offer when they aren't joining.",
    kind: "write",
    audience: "manager",
    ...fromSpec(closeOfferSpec),
    changes: "one",
    action: at("people/offer-actions", "closeOfferAction"),
    agent: false,
    agentNote: OFFERS_NOTE,
  },
  {
    name: "offers.join",
    description: "Send an accepted job offer to the employee to sign in the app.",
    kind: "write",
    audience: "manager",
    ...fromSpec(joinOfferSpec),
    changes: "one",
    action: at("people/offer-actions", "joinOfferAction"),
    agent: false,
    agentNote: OFFERS_NOTE,
  },
  {
    name: "payroll.preview_pay_review",
    description: "Work out what a pay review would change and cost.",
    kind: "read",
    audience: "manager",
    ...fromSpec(previewPayReviewSpec),
    changes: "none",
    action: at("payroll/pay-review-actions", "previewPayReviewAction"),
    agent: false,
    agentNote: PAY_REVIEW_NOTE,
  },
  {
    name: "payroll.propose_pay_review",
    description: "Propose a raise for chosen people and send it for approval.",
    kind: "money",
    audience: "manager",
    ...fromSpec(proposePayReviewSpec),
    changes: "many",
    action: at("payroll/pay-review-actions", "proposePayReviewAction"),
    agent: false,
    agentNote: PAY_REVIEW_NOTE,
  },
  {
    name: "payroll.decide_pay_review",
    description: "Approve, reject or withdraw a pay review.",
    kind: "money",
    audience: "manager",
    ...fromSpec(decidePayReviewSpec),
    changes: "many",
    action: at("payroll/pay-review-actions", "decidePayReviewAction"),
    agent: false,
    agentNote: PAY_REVIEW_NOTE,
  },
  {
    name: "people.set_headcount",
    description: "Set how many people a branch or department should have from a month.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setHeadcountSpec),
    changes: "one",
    action: at("people/headcount-actions", "setHeadcountAction"),
    agent: false,
    agentNote: HEADCOUNT_NOTE,
  },
  {
    name: "people.save_group",
    description: "Make or change a saved group of people.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveGroupSpec),
    changes: "one",
    action: at("people/group-actions", "saveGroupAction"),
    agent: false,
    agentNote: GROUPS_NOTE,
  },
  {
    name: "people.delete_group",
    description: "Delete a saved group.",
    kind: "write",
    audience: "manager",
    ...fromSpec(deleteGroupSpec),
    changes: "one",
    action: at("people/group-actions", "deleteGroupAction"),
    agent: false,
    agentNote: GROUPS_NOTE,
  },
  {
    name: "reports.save",
    description: "Save or change a report's layout.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveReportSpec),
    changes: "one",
    action: at("reports/builder-actions", "saveReportAction"),
    agent: false,
    agentNote: REPORTS_NOTE,
  },
  {
    name: "reports.delete",
    description: "Delete a saved report.",
    kind: "write",
    audience: "manager",
    ...fromSpec(deleteReportSpec),
    changes: "one",
    action: at("reports/builder-actions", "deleteReportAction"),
    agent: false,
    agentNote: REPORTS_NOTE,
  },
  {
    name: "letters.save_template",
    description: "Write a letter's wording or change it, as the next version.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveLetterTemplateSpec),
    changes: "one",
    action: at("people/letter-actions", "saveLetterTemplateAction"),
    agent: false,
    agentNote: LETTERS_NOTE,
  },
  {
    name: "letters.archive_template",
    description: "Archive a letter's wording or bring it back.",
    kind: "write",
    audience: "manager",
    ...fromSpec(archiveLetterTemplateSpec),
    changes: "one",
    action: at("people/letter-actions", "archiveLetterTemplateAction"),
    agent: false,
    agentNote: LETTERS_NOTE,
  },
  {
    name: "letters.preview",
    description: "Fill a letter in for one person and count who would get it.",
    kind: "read",
    audience: "manager",
    ...fromSpec(previewLetterSpec),
    changes: "none",
    action: at("people/letter-actions", "previewLetterAction"),
    agent: false,
    agentNote: LETTERS_NOTE,
  },
  {
    name: "letters.send",
    description: "Send a letter to people or to a group.",
    kind: "write",
    audience: "manager",
    ...fromSpec(sendLetterSpec),
    changes: "many",
    action: at("people/letter-actions", "sendLetterAction"),
    agent: false,
    agentNote: LETTERS_NOTE,
  },
  {
    name: "letters.stop",
    description: "Stop a policy going to people who join, or take it back.",
    kind: "write",
    audience: "manager",
    ...fromSpec(stopPolicySpec),
    changes: "many",
    action: at("people/letter-actions", "stopPolicyAction"),
    agent: false,
    agentNote: LETTERS_NOTE,
  },
  {
    name: "letters.withdraw",
    description: "Withdraw a letter nobody has signed.",
    kind: "write",
    audience: "manager",
    ...fromSpec(withdrawLetterSpec),
    changes: "one",
    action: at("people/letter-actions", "withdrawLetterAction"),
    agent: false,
    agentNote: LETTERS_NOTE,
  },
  {
    name: "letters.on_paper",
    description: "Record that a letter was signed on paper.",
    kind: "write",
    audience: "manager",
    ...fromSpec(paperLetterSpec),
    changes: "one",
    action: at("people/letter-actions", "letterOnPaperAction"),
    agent: false,
    agentNote: LETTERS_NOTE,
  },
  {
    name: "me.sign_letter",
    description: "Sign one's own letter.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: ownLetterInput,
    changes: "one",
    action: at("people/own-letter-actions", "signOwnLetterAction"),
    agent: false,
    agentNote: LETTERS_NOTE,
  },
  {
    name: "me.confirm_letter",
    description: "Say one has read one's own letter.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: ownLetterInput,
    changes: "one",
    action: at("people/own-letter-actions", "confirmOwnLetterAction"),
    agent: false,
    agentNote: LETTERS_NOTE,
  },
  {
    name: "me.decline_letter",
    description: "Say one doesn't agree to one's own letter.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: ownLetterInput,
    changes: "one",
    action: at("people/own-letter-actions", "declineOwnLetterAction"),
    agent: false,
    agentNote: LETTERS_NOTE,
  },
  // Slice 3.2, expense claims (docs/PHASE_12_WAVE_3.md): nothing through Lira.
  {
    name: "expenses.send",
    description: "Send an expense claim of your own with a photo of the receipt.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: submitExpenseSchema,
    changes: "one",
    action: at("people/expense-actions", "sendExpenseAction"),
    agent: false,
    agentNote: EXPENSES_NOTE,
  },
  {
    name: "expenses.withdraw",
    description: "Take back your own expense claim while it is waiting.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: withdrawExpenseSchema,
    changes: "one",
    action: at("people/expense-actions", "withdrawExpenseAction"),
    agent: false,
    agentNote: EXPENSES_NOTE,
  },
  {
    name: "expenses.decide",
    description: "Approve or reject an expense claim.",
    kind: "write",
    audience: "manager",
    ...fromSpec(decideExpenseSpec),
    changes: "one",
    action: at("people/expense-actions", "decideExpenseAction"),
    agent: false,
    agentNote: EXPENSES_NOTE,
  },
  {
    name: "expenses.cancel",
    description: "Cancel an approved expense claim and reverse its cost.",
    kind: "write",
    audience: "manager",
    ...fromSpec(cancelExpenseSpec),
    changes: "one",
    action: at("people/expense-actions", "cancelExpenseAction"),
    agent: false,
    agentNote: EXPENSES_NOTE,
  },
  {
    name: "expenses.paid_outside",
    description: "Record an approved expense claim as paid outside payroll.",
    kind: "write",
    audience: "manager",
    ...fromSpec(paidOutsideExpenseSpec),
    changes: "one",
    action: at("people/expense-actions", "paidOutsideExpenseAction"),
    agent: false,
    agentNote: EXPENSES_NOTE,
  },
  {
    name: "expenses.undo_paid_outside",
    description: "Undo an expense claim recorded as paid outside payroll.",
    kind: "write",
    audience: "manager",
    ...fromSpec(undoPaidOutsideExpenseSpec),
    changes: "one",
    action: at("people/expense-actions", "undoPaidOutsideExpenseAction"),
    agent: false,
    agentNote: EXPENSES_NOTE,
  },
  {
    name: "expenses.costing",
    description: "Move an approved claim's cost to a site or client, or bill it on.",
    kind: "write",
    audience: "manager",
    ...fromSpec(costExpenseSpec),
    changes: "one",
    action: at("people/expense-actions", "costExpenseAction"),
    agent: false,
    agentNote: EXPENSES_NOTE,
  },
  {
    name: "purchases.quote_start",
    description: "Start uploading a quote for a purchase request.",
    kind: "write",
    audience: "manager",
    ...fromSpec(startQuoteSpec),
    changes: "one",
    action: at("business/purchase-actions", "startPurchaseQuoteAction"),
    agent: false,
    agentNote: BUYING_NOTE,
  },
  {
    name: "purchases.save",
    description: "Send a purchase request, or change one's own and start the approvals again.",
    kind: "write",
    audience: "manager",
    ...fromSpec(savePurchaseSpec),
    changes: "one",
    action: at("business/purchase-actions", "savePurchaseAction"),
    agent: false,
    agentNote: BUYING_NOTE,
  },
  {
    name: "purchases.decide",
    description: "Approve a purchase request, or not, with a reason.",
    kind: "write",
    audience: "manager",
    ...fromSpec(decidePurchaseSpec),
    changes: "one",
    action: at("business/purchase-actions", "decidePurchaseAction"),
    agent: false,
    agentNote: BUYING_NOTE,
  },
  {
    name: "purchases.withdraw",
    description: "Take back one's own purchase request.",
    kind: "write",
    audience: "manager",
    ...fromSpec(withdrawPurchaseSpec),
    changes: "one",
    action: at("business/purchase-actions", "withdrawPurchaseAction"),
    agent: false,
    agentNote: BUYING_NOTE,
  },
  {
    name: "purchases.switch",
    description: "Switch Buying on or off.",
    kind: "write",
    audience: "manager",
    ...fromSpec(buyingSwitchSpec),
    changes: "one",
    action: at("business/purchase-actions", "buyingSwitchAction"),
    agent: false,
    agentNote: BUYING_NOTE,
  },
  {
    name: "purchases.first_approver",
    description: "Choose who approves purchase requests first.",
    kind: "write",
    audience: "manager",
    ...fromSpec(firstApproverSpec),
    changes: "one",
    action: at("business/purchase-actions", "firstApproverAction"),
    agent: false,
    agentNote: BUYING_NOTE,
  },
  {
    name: "expenses.settings",
    description: "Switch expense claims on or off and set the second-approval limit.",
    kind: "write",
    audience: "manager",
    ...fromSpec(expenseSettingsSpec),
    changes: "one",
    action: at("people/expense-actions", "expenseSettingsAction"),
    agent: false,
    agentNote: EXPENSES_NOTE,
  },
  // Slice 4.2b, stand-ins: named, ended and used on screen only.
  {
    name: "stand_ins.set",
    description: "Name another manager to approve while you are away.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setStandInSpec),
    changes: "one",
    action: at("people/stand-in-actions", "setStandInAction"),
    agent: false,
    agentNote: "Stand-ins work on screen.",
  },
  {
    name: "stand_ins.end",
    description: "End a stand-in early.",
    kind: "write",
    audience: "manager",
    ...fromSpec(endStandInSpec),
    changes: "one",
    action: at("people/stand-in-actions", "endStandInAction"),
    agent: false,
    agentNote: "Stand-ins work on screen.",
  },
  {
    name: "stand_ins.decide",
    description: "Approve or decline a request as someone's stand-in.",
    kind: "write",
    audience: "manager",
    ...fromSpec(decideStandInSpec),
    changes: "one",
    action: at("people/stand-in-actions", "decideStandInAction"),
    agent: false,
    agentNote: "Stand-ins work on screen.",
  },
  // Slice 4.2a, the extra approval step: given and set on screen only.
  {
    name: "approvals.decide_extra",
    description: "Approve or decline a request at the company's extra approval step.",
    kind: "write",
    audience: "manager",
    ...fromSpec(decideExtraSpec),
    changes: "one",
    action: at("people/extra-approval-actions", "decideExtraAction"),
    agent: false,
    agentNote: "Approvals at the extra step are given on screen.",
  },
  {
    name: "approvals.set_extra_step",
    description: "Set the extra approval step for leave or expense claims.",
    kind: "write",
    audience: "manager",
    ...fromSpec(extraStepSpec),
    changes: "one",
    action: at("people/extra-approval-actions", "saveExtraStepAction"),
    agent: false,
    agentNote: "Approval steps are changed on screen.",
  },
  // Slice 4.3c, branch managers: nothing through Lira, which is closed to them anyway.
  {
    name: "team.set_branch_limit",
    description: "Choose which branches an operations manager sees, or lift the limit.",
    kind: "write",
    audience: "manager",
    ...fromSpec(branchLimitSpec),
    changes: "one",
    action: at("identity/branch-limit-actions", "saveBranchLimitAction"),
    agent: false,
    agentNote: "Who sees what is changed on screen by an owner.",
  },
  {
    name: "branch.assign_shift",
    description: "A limited manager adds a person to a shift at their branch.",
    kind: "write",
    audience: "manager",
    roles: ["ops_manager"],
    input: assignBranchSchema,
    changes: "one",
    action: at("people/branch-actions", "assignBranchShiftAction"),
    agent: false,
    agentNote: "Lira is closed to managers limited to branches.",
  },
  {
    name: "branch.remove_shift",
    description: "A limited manager takes a person off a shift at their branch.",
    kind: "write",
    audience: "manager",
    roles: ["ops_manager"],
    input: removeBranchSchema,
    changes: "one",
    action: at("people/branch-actions", "removeBranchShiftAction"),
    agent: false,
    agentNote: "Lira is closed to managers limited to branches.",
  },
  {
    name: "branch.publish_rota",
    description: "A limited manager publishes one week of their branch's rota.",
    kind: "write",
    audience: "manager",
    roles: ["ops_manager"],
    input: publishBranchSchema,
    changes: "many",
    action: at("people/branch-actions", "publishBranchRotaAction"),
    agent: false,
    agentNote: "Lira is closed to managers limited to branches.",
  },
  {
    name: "branch.decide_hours",
    description: "A limited manager approves or rejects a day of hours at their branch.",
    kind: "write",
    audience: "manager",
    roles: ["ops_manager"],
    input: decideBranchHoursSchema,
    changes: "one",
    action: at("people/branch-actions", "decideBranchHoursAction"),
    agent: false,
    agentNote: "Lira is closed to managers limited to branches.",
  },
  {
    name: "branch.decide_leave",
    description: "A limited manager decides step one of leave for a person at their branch.",
    kind: "write",
    audience: "manager",
    roles: ["ops_manager"],
    input: decideBranchLeaveSchema,
    changes: "one",
    action: at("people/branch-actions", "decideBranchLeaveAction"),
    agent: false,
    agentNote: "Lira is closed to managers limited to branches.",
  },
  // Slice 3.8, the health plan register and pension file columns: nothing through Lira.
  {
    name: "health_plans.switch",
    description: "Switch the health plan register on or off.",
    kind: "write",
    audience: "manager",
    ...fromSpec(healthSwitchSpec),
    changes: "one",
    action: at("people/health-plan-actions", "healthSwitchAction"),
    agent: false,
    agentNote: HEALTH_REGISTER_NOTE,
  },
  {
    name: "health_plans.save_plan",
    description: "Add, rename or retire a health plan name.",
    kind: "write",
    audience: "manager",
    ...fromSpec(healthPlanSpec),
    changes: "one",
    action: at("people/health-plan-actions", "healthPlanAction"),
    agent: false,
    agentNote: HEALTH_REGISTER_NOTE,
  },
  {
    name: "health_plans.save_entry",
    description: "Add or change who is on a health plan.",
    kind: "write",
    audience: "manager",
    ...fromSpec(enrolmentSpec),
    changes: "one",
    action: at("people/health-plan-actions", "enrolmentAction"),
    agent: false,
    agentNote: HEALTH_REGISTER_NOTE,
  },
  {
    name: "health_plans.remove_entry",
    description: "Remove a health plan entry made by mistake.",
    kind: "write",
    audience: "manager",
    ...fromSpec(removeEnrolmentSpec),
    changes: "one",
    action: at("people/health-plan-actions", "removeEnrolmentAction"),
    agent: false,
    agentNote: HEALTH_REGISTER_NOTE,
  },
  {
    name: "payroll.save_pension_columns",
    description: "Choose the columns of a pension schedule.",
    kind: "write",
    audience: "manager",
    ...fromSpec(savePensionLayoutSpec),
    changes: "one",
    action: at("payroll/pension-layout-actions", "savePensionLayoutAction"),
    agent: false,
    agentNote: HEALTH_REGISTER_NOTE,
  },
  // Slice 3.10, contractor payments: on screen only (money, bank accounts and two people).
  {
    name: "contractors.switch",
    description: "Switch contractor payments on or off.",
    kind: "write",
    audience: "manager",
    ...fromSpec(contractorsSwitchSpec),
    changes: "one",
    action: at("payroll/contractor-actions", "contractorsSwitchAction"),
    agent: false,
    agentNote: CONTRACTORS_NOTE,
  },
  {
    name: "bills.decide",
    description: "Approve or reject a supplier bill for payment.",
    kind: "write",
    audience: "manager",
    ...fromSpec(decideBillSpec),
    changes: "many",
    action: at("revenue/bill-payment-actions", "decideBillAction"),
    agent: false,
    agentNote: "Supplier bills and payments are decided and made by a person (slice 6.3b).",
  },
  {
    name: "bills.make_bank_file",
    description: "Make a bank file of approved supplier bills.",
    kind: "write",
    audience: "manager",
    ...fromSpec(billFileMakeSpec),
    changes: "many",
    action: at("revenue/bill-payment-actions", "billFileMakeAction"),
    agent: false,
    agentNote: "Supplier bills and payments are decided and made by a person (slice 6.3b).",
  },
  {
    name: "bills.download_bank_file",
    description: "Download a supplier bank file.",
    kind: "write",
    audience: "manager",
    ...fromSpec(billBatchDownloadSpec),
    changes: "many",
    action: at("revenue/bill-payment-actions", "billBatchDownloadAction"),
    agent: false,
    agentNote: "Supplier bills and payments are decided and made by a person (slice 6.3b).",
  },
  {
    name: "bills.void_bank_file",
    description: "Void a supplier bank file.",
    kind: "write",
    audience: "manager",
    ...fromSpec(billBatchVoidSpec),
    changes: "many",
    action: at("revenue/bill-payment-actions", "billBatchVoidAction"),
    agent: false,
    agentNote: "Supplier bills and payments are decided and made by a person (slice 6.3b).",
  },
  {
    name: "bills.mark_paid",
    description: "Mark a supplier bank file as paid.",
    kind: "write",
    audience: "manager",
    ...fromSpec(billBatchPaidSpec),
    changes: "many",
    action: at("revenue/bill-payment-actions", "billBatchPaidAction"),
    agent: false,
    agentNote: "Supplier bills and payments are decided and made by a person (slice 6.3b).",
  },
  {
    name: "bills.record_not_paid",
    description: "Say the bank didn't pay a supplier.",
    kind: "write",
    audience: "manager",
    ...fromSpec(billBounceSpec),
    changes: "many",
    action: at("revenue/bill-payment-actions", "billBounceAction"),
    agent: false,
    agentNote: "Supplier bills and payments are decided and made by a person (slice 6.3b).",
  },
  {
    name: "bills.add_supplier",
    description: "Add a supplier to the list of people the company pays.",
    kind: "write",
    audience: "manager",
    ...fromSpec(addSupplierSpec),
    changes: "one",
    action: at("revenue/bill-actions", "addSupplierAction"),
    agent: false,
    agentNote: "Supplier bills and accounts are entered by a person (slice 6.3a).",
  },
  {
    name: "bills.start_invoice_upload",
    description: "Start the upload of a supplier's invoice.",
    kind: "write",
    audience: "manager",
    ...fromSpec(startBillFileSpec),
    changes: "one",
    action: at("revenue/bill-actions", "startBillFileAction"),
    agent: false,
    agentNote: "Supplier bills and accounts are entered by a person (slice 6.3a).",
  },
  {
    name: "bills.add",
    description: "Record a supplier's bill and its tax.",
    kind: "write",
    audience: "manager",
    ...fromSpec(addBillSpec),
    changes: "one",
    action: at("revenue/bill-actions", "addBillAction"),
    agent: false,
    agentNote: "Supplier bills and accounts are entered by a person (slice 6.3a).",
  },
  {
    name: "bills.set_vat_claim",
    description: "Mark whether a waiting bill's VAT can be claimed.",
    kind: "write",
    audience: "manager",
    ...fromSpec(billVatSpec),
    changes: "one",
    action: at("revenue/bill-actions", "billVatAction"),
    agent: false,
    agentNote: "Supplier bills and accounts are entered by a person (slice 6.3a).",
  },
  {
    name: "bills.require_request",
    description: "Choose whether every supplier bill needs an approved purchase request.",
    kind: "write",
    audience: "manager",
    ...fromSpec(billsNeedRequestSpec),
    changes: "one",
    action: at("revenue/bill-actions", "billsNeedRequestAction"),
    agent: false,
    agentNote: "Supplier bills and accounts are entered by a person (slice 6.3a).",
  },
  {
    name: "bills.cancel",
    description: "Cancel a waiting supplier bill with a reason.",
    kind: "write",
    audience: "manager",
    ...fromSpec(cancelBillSpec),
    changes: "one",
    action: at("revenue/bill-actions", "cancelBillAction"),
    agent: false,
    agentNote: "Supplier bills and accounts are entered by a person (slice 6.3a).",
  },
  {
    name: "bills.read_supplier_file",
    description: "Read an uploaded list of suppliers to be paid, keeping nothing.",
    kind: "write",
    audience: "manager",
    ...fromSpec(readSupplierFileSpec),
    changes: "none",
    action: at("revenue/bill-actions", "readSupplierFileAction"),
    agent: false,
    agentNote: "Supplier bills and accounts are entered by a person (slice 6.3a).",
  },
  {
    name: "bills.preview_supplier_file",
    description: "Check the rows of an uploaded supplier list.",
    kind: "write",
    audience: "manager",
    ...fromSpec(previewSupplierFileSpec),
    changes: "none",
    action: at("revenue/bill-actions", "previewSupplierFileAction"),
    agent: false,
    agentNote: "Supplier bills and accounts are entered by a person (slice 6.3a).",
  },
  {
    name: "bills.add_from_file",
    description: "Record the confirmed bills from an uploaded supplier list.",
    kind: "write",
    audience: "manager",
    ...fromSpec(confirmSupplierFileSpec),
    changes: "many",
    action: at("revenue/bill-actions", "confirmSupplierFileAction"),
    agent: false,
    agentNote: "Supplier bills and accounts are entered by a person (slice 6.3a).",
  },
  {
    name: "bills.open_invoice",
    description: "Download the invoice attached to a supplier bill.",
    kind: "write",
    audience: "manager",
    ...fromSpec(billFileLinkSpec),
    changes: "one",
    action: at("revenue/bill-actions", "billFileAction"),
    agent: false,
    agentNote: "Supplier bills and accounts are entered by a person (slice 6.3a).",
  },
  {
    name: "contractors.save",
    description: "Add or change a contractor.",
    kind: "write",
    audience: "manager",
    ...fromSpec(contractorSpec),
    changes: "one",
    action: at("payroll/contractor-actions", "contractorAction"),
    agent: false,
    agentNote: CONTRACTORS_NOTE,
  },
  {
    name: "contractors.add_account",
    description: "Enter a contractor's bank account for a second person to approve.",
    kind: "write",
    audience: "manager",
    ...fromSpec(contractorAccountSpec),
    changes: "one",
    action: at("payroll/contractor-actions", "contractorAccountAction"),
    agent: false,
    agentNote: CONTRACTORS_NOTE,
  },
  {
    name: "contractors.decide_account",
    description: "Approve, reject or withdraw a contractor's bank account.",
    kind: "write",
    audience: "manager",
    ...fromSpec(contractorAccountDecisionSpec),
    changes: "one",
    action: at("payroll/contractor-actions", "contractorAccountDecisionAction"),
    agent: false,
    agentNote: CONTRACTORS_NOTE,
  },
  {
    name: "contractors.add_payment",
    description: "Enter a contractor payment for a second person to approve.",
    kind: "write",
    audience: "manager",
    ...fromSpec(contractorPaymentSpec),
    changes: "one",
    action: at("payroll/contractor-actions", "contractorPaymentAction"),
    agent: false,
    agentNote: CONTRACTORS_NOTE,
  },
  {
    name: "contractors.decide_payment",
    description: "Approve, reject or cancel a contractor payment.",
    kind: "write",
    audience: "manager",
    ...fromSpec(contractorPaymentDecisionSpec),
    changes: "one",
    action: at("payroll/contractor-actions", "contractorPaymentDecisionAction"),
    agent: false,
    agentNote: CONTRACTORS_NOTE,
  },
  {
    name: "contractors.make_file",
    description: "Make the bank file for approved contractor payments.",
    kind: "write",
    audience: "manager",
    ...fromSpec(contractorFileSpec),
    changes: "many",
    action: at("payroll/contractor-actions", "contractorFileAction"),
    agent: false,
    agentNote: CONTRACTORS_NOTE,
  },
  {
    name: "contractors.download_file",
    description: "Download a contractor bank file.",
    kind: "write",
    audience: "manager",
    ...fromSpec(contractorDownloadSpec),
    changes: "one",
    action: at("payroll/contractor-actions", "contractorDownloadAction"),
    agent: false,
    agentNote: CONTRACTORS_NOTE,
  },
  {
    name: "contractors.void_file",
    description: "Void a contractor bank file.",
    kind: "write",
    audience: "manager",
    ...fromSpec(contractorVoidSpec),
    changes: "many",
    action: at("payroll/contractor-actions", "contractorVoidAction"),
    agent: false,
    agentNote: CONTRACTORS_NOTE,
  },
  {
    name: "contractors.record_bounce",
    description: "Record that the bank didn't pay a contractor payment.",
    kind: "write",
    audience: "manager",
    ...fromSpec(contractorBounceSpec),
    changes: "one",
    action: at("payroll/contractor-actions", "contractorBounceAction"),
    agent: false,
    agentNote: CONTRACTORS_NOTE,
  },
  {
    name: "contractors.mark_paid",
    description: "Mark a contractor bank file as paid.",
    kind: "write",
    audience: "manager",
    ...fromSpec(contractorPaidSpec),
    changes: "many",
    action: at("payroll/contractor-actions", "contractorPaidAction"),
    agent: false,
    agentNote: CONTRACTORS_NOTE,
  },
  // Slice 3.6, named allowances: on screen only.
  {
    name: "payroll.add_allowance_item",
    description: "Add a named allowance to the company's list.",
    kind: "write",
    audience: "manager",
    ...fromSpec(addPayItemSpec),
    changes: "one",
    action: at("payroll/pay-item-actions", "addPayItemAction"),
    agent: false,
    agentNote: ALLOWANCES_NOTE,
  },
  {
    name: "payroll.retire_allowance_item",
    description: "Retire a named allowance, or bring it back.",
    kind: "write",
    audience: "manager",
    ...fromSpec(retirePayItemSpec),
    changes: "one",
    action: at("payroll/pay-item-actions", "retirePayItemAction"),
    agent: false,
    agentNote: ALLOWANCES_NOTE,
  },
  // Slice 3.7, pay grades: on screen only.
  {
    name: "payroll.set_pay_grades",
    description: "Switch pay grades on or off.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setPayGradesSpec),
    changes: "one",
    action: at("payroll/pay-grade-actions", "setPayGradesAction"),
    agent: false,
    agentNote: GRADES_NOTE,
  },
  {
    name: "payroll.add_pay_grade",
    description: "Add a pay grade to the table.",
    kind: "write",
    audience: "manager",
    ...fromSpec(addPayGradeSpec),
    changes: "one",
    action: at("payroll/pay-grade-actions", "addPayGradeAction"),
    agent: false,
    agentNote: GRADES_NOTE,
  },
  {
    name: "payroll.add_pay_grade_step",
    description: "Add a step with its amounts to a pay grade.",
    kind: "write",
    audience: "manager",
    ...fromSpec(addPayGradeStepSpec),
    changes: "one",
    action: at("payroll/pay-grade-actions", "addPayGradeStepAction"),
    agent: false,
    agentNote: GRADES_NOTE,
  },
  {
    name: "payroll.propose_pay_grade_change",
    description: "Propose new amounts for a grade step, for a second person to approve.",
    kind: "write",
    audience: "manager",
    ...fromSpec(proposePayGradeChangeSpec),
    changes: "one",
    action: at("payroll/pay-grade-actions", "proposePayGradeChangeAction"),
    agent: false,
    agentNote: GRADES_NOTE,
  },
  {
    name: "payroll.decide_pay_grade_change",
    description: "Approve, reject or withdraw new amounts for a grade step.",
    kind: "write",
    audience: "manager",
    ...fromSpec(decidePayGradeChangeSpec),
    changes: "many",
    action: at("payroll/pay-grade-actions", "decidePayGradeChangeAction"),
    agent: false,
    agentNote: GRADES_NOTE,
  },
  {
    name: "people.assign_pay_grade",
    description: "Put a person on a pay grade and step from a date.",
    kind: "write",
    audience: "manager",
    ...fromSpec(assignPayGradeSpec),
    changes: "one",
    action: at("payroll/pay-grade-actions", "assignPayGradeAction"),
    agent: false,
    agentNote: GRADES_NOTE,
  },
  // Slice 2.4, the equipment register (docs/PHASE_12_WAVE_2.md "What 2.4 built"): one read, no card.
  {
    name: "equipment.who_has",
    description:
      "Lists who has which company laptop, radio or key, or what people who left haven't returned.",
    kind: "read",
    audience: "manager",
    roles: EQUIPMENT_READERS,
    input: equipmentInput,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }, input) =>
      loadEquipmentForLira(supabase, organisationId, equipmentInput.parse(input)),
    agent: true,
  },
  {
    name: "equipment.record",
    description:
      "Record that equipment was given, taken back, moved, lost, found, damaged or written off.",
    kind: "write",
    audience: "manager",
    ...fromSpec(recordEquipmentSpec),
    changes: "many",
    action: at("people/equipment-actions", "recordEquipmentAction"),
    agent: false,
    agentNote: EQUIPMENT,
  },
  {
    name: "equipment.undo",
    description: "Undo the last line of the equipment register about an item.",
    kind: "write",
    audience: "manager",
    ...fromSpec(undoEquipmentSpec),
    changes: "one",
    action: at("people/equipment-actions", "undoEquipmentAction"),
    agent: false,
    agentNote: EQUIPMENT,
  },
  {
    name: "equipment.signed_on_paper",
    description: "Record that a person signed for equipment on paper.",
    kind: "write",
    audience: "manager",
    ...fromSpec(equipmentOnPaperSpec),
    changes: "one",
    action: at("people/equipment-actions", "equipmentOnPaperAction"),
    agent: false,
    agentNote: EQUIPMENT,
  },
  {
    name: "equipment.save_item",
    description: "Add an item to the equipment register or correct its details.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveEquipmentItemSpec),
    changes: "one",
    action: at("people/equipment-actions", "saveEquipmentItemAction"),
    agent: false,
    agentNote: EQUIPMENT,
  },
  {
    name: "equipment.stop_item",
    description: "Stop handing out something given in numbers, or start again.",
    kind: "write",
    audience: "manager",
    ...fromSpec(stopEquipmentItemSpec),
    changes: "one",
    action: at("people/equipment-actions", "stopEquipmentItemAction"),
    agent: false,
    agentNote: EQUIPMENT,
  },
  {
    name: "equipment.save_kind",
    description: "Add or rename a kind of equipment.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveEquipmentKindSpec),
    changes: "one",
    action: at("people/equipment-actions", "saveEquipmentKindAction"),
    agent: false,
    agentNote: EQUIPMENT,
  },
  {
    name: "equipment.archive_kind",
    description: "Archive a kind of equipment or bring it back.",
    kind: "write",
    audience: "manager",
    ...fromSpec(archiveEquipmentKindSpec),
    changes: "one",
    action: at("people/equipment-actions", "archiveEquipmentKindAction"),
    agent: false,
    agentNote: EQUIPMENT,
  },
  {
    name: "equipment.find_person",
    description: "Find a person to give equipment to.",
    kind: "write",
    audience: "manager",
    ...fromSpec(findEquipmentPersonSpec),
    changes: "none",
    action: at("people/equipment-actions", "findEquipmentPersonAction"),
    agent: false,
    agentNote: EQUIPMENT,
  },
  {
    name: "equipment.find_item",
    description: "Find equipment nobody has now.",
    kind: "write",
    audience: "manager",
    ...fromSpec(findEquipmentSpec),
    changes: "none",
    action: at("people/equipment-actions", "findEquipmentAction"),
    agent: false,
    agentNote: EQUIPMENT,
  },
  {
    name: "equipment.import",
    description: "Check or save a file of equipment for the first load.",
    kind: "write",
    audience: "manager",
    ...fromSpec(equipmentFileSpec),
    changes: "many",
    action: at("people/equipment-actions", "equipmentFileAction"),
    agent: false,
    agentNote: EQUIPMENT,
  },
  {
    name: "me.answer_equipment",
    description: "Say one received something the company gave, or that something is wrong.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: answerSchema,
    changes: "one",
    action: at("people/own-equipment-actions", "answerEquipmentAction"),
    agent: false,
    agentNote: EQUIPMENT,
  },
  // Slice 5.5, surveys: on screen only. Lira neither runs nor answers them.
  {
    name: "surveys.save",
    description: "Write or change a draft survey.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveSpec),
    changes: "one",
    action: at("surveys/actions", "saveSurveyAction"),
    agent: false,
    agentNote: SURVEYS_NOTE,
  },
  {
    name: "surveys.open",
    description: "Open a survey to the people it asks.",
    kind: "write",
    audience: "manager",
    ...fromSpec(openSpec),
    changes: "one",
    action: at("surveys/actions", "openSurveyAction"),
    agent: false,
    agentNote: SURVEYS_NOTE,
  },
  {
    name: "surveys.close",
    description: "Close a survey for good and work out its results.",
    kind: "write",
    audience: "manager",
    ...fromSpec(closeSpec),
    changes: "one",
    action: at("surveys/actions", "closeSurveyAction"),
    agent: false,
    agentNote: SURVEYS_NOTE,
  },
  {
    name: "surveys.delete_draft",
    description: "Delete a draft survey.",
    kind: "write",
    audience: "manager",
    ...fromSpec(deleteSpec),
    changes: "one",
    action: at("surveys/actions", "deleteSurveyAction"),
    agent: false,
    agentNote: SURVEYS_NOTE,
  },
  {
    name: "me.answer_survey",
    description: "Answer a survey one was asked, without one's name.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: submitSurveySchema,
    changes: "one",
    action: at("surveys/actions", "submitSurveyAction"),
    agent: false,
    agentNote: SURVEYS_NOTE,
  },
  {
    name: "hiring.save_opening",
    description: "Add or change a job opening.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveOpeningSpec),
    changes: "one",
    action: at("people/hiring-actions", "saveOpeningAction"),
    agent: false,
    agentNote: HIRING,
  },
  {
    name: "hiring.opening_status",
    description: "Close a job opening, or open it again.",
    kind: "write",
    audience: "manager",
    ...fromSpec(openingStatusSpec),
    changes: "many",
    action: at("people/hiring-actions", "openingStatusAction"),
    agent: false,
    agentNote: HIRING,
  },
  {
    name: "hiring.public_page",
    description: "Turn an opening's public application link on or off.",
    kind: "write",
    audience: "manager",
    ...fromSpec(publicPageSpec),
    changes: "one",
    action: at("people/hiring-actions", "publicPageAction"),
    agent: false,
    agentNote: HIRING,
  },
  {
    name: "hiring.add_applicant",
    description: "Add a job applicant.",
    kind: "write",
    audience: "manager",
    ...fromSpec(addApplicantSpec),
    changes: "one",
    action: at("people/hiring-actions", "addApplicantAction"),
    agent: false,
    agentNote: HIRING,
  },
  {
    name: "hiring.update_applicant",
    description: "Change a job applicant's details.",
    kind: "write",
    audience: "manager",
    ...fromSpec(updateApplicantSpec),
    changes: "one",
    action: at("people/hiring-actions", "updateApplicantAction"),
    agent: false,
    agentNote: HIRING,
  },
  {
    name: "hiring.move_applicant",
    description: "Move a job applicant to another stage.",
    kind: "write",
    audience: "manager",
    ...fromSpec(stageSpec),
    changes: "one",
    action: at("people/hiring-actions", "applicantStageAction"),
    agent: false,
    agentNote: HIRING,
  },
  {
    name: "hiring.keep_application",
    description: "Keep a job application for a dispute, or release it.",
    kind: "write",
    audience: "manager",
    ...fromSpec(holdSpec),
    changes: "one",
    action: at("people/hiring-actions", "applicantHoldAction"),
    agent: false,
    agentNote: HIRING,
  },
  {
    name: "hiring.add_note",
    description: "Add a note on a job applicant.",
    kind: "write",
    audience: "manager",
    ...fromSpec(noteSpec),
    changes: "one",
    action: at("people/hiring-actions", "applicantNoteAction"),
    agent: false,
    agentNote: HIRING,
  },
  {
    name: "hiring.delete_application",
    description: "Delete a job application.",
    kind: "write",
    audience: "manager",
    ...fromSpec(deleteApplicantSpec),
    changes: "one",
    action: at("people/hiring-actions", "deleteApplicantAction"),
    agent: false,
    agentNote: HIRING,
  },
  {
    name: "hiring.start_cv",
    description: "Start uploading an applicant's CV.",
    kind: "write",
    audience: "manager",
    ...fromSpec(startCvSpec),
    changes: "one",
    action: at("people/hiring-actions", "startCvAction"),
    agent: false,
    agentNote: HIRING,
  },
  {
    name: "hiring.attach_cv",
    description: "Attach the uploaded CV to an application.",
    kind: "write",
    audience: "manager",
    ...fromSpec(attachCvSpec),
    changes: "one",
    action: at("people/hiring-actions", "attachCvAction"),
    agent: false,
    agentNote: HIRING,
  },
  {
    name: "training.save_course",
    description: "Add or change a course.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveCourseSpec),
    changes: "one",
    action: at("people/training-actions", "saveCourseAction"),
    agent: false,
    agentNote: TRAINING,
  },
  {
    name: "training.course_status",
    description: "Stop using a course, or use it again.",
    kind: "write",
    audience: "manager",
    ...fromSpec(courseStatusSpec),
    changes: "one",
    action: at("people/training-actions", "courseStatusAction"),
    agent: false,
    agentNote: TRAINING,
  },
  {
    name: "training.assign",
    description: "Give a course to people.",
    kind: "write",
    audience: "manager",
    ...fromSpec(assignTrainingSpec),
    changes: "many",
    action: at("people/training-actions", "assignTrainingAction"),
    agent: false,
    agentNote: TRAINING,
  },
  {
    name: "training.confirm",
    description: "Confirm that people finished a course.",
    kind: "write",
    audience: "manager",
    ...fromSpec(confirmTrainingSpec),
    changes: "many",
    action: at("people/training-actions", "confirmTrainingAction"),
    agent: false,
    agentNote: TRAINING,
  },
  {
    name: "training.refuse",
    description: "Send a finished course back, or cancel one.",
    kind: "write",
    audience: "manager",
    ...fromSpec(refuseTrainingSpec),
    changes: "one",
    action: at("people/training-actions", "refuseTrainingAction"),
    agent: false,
    agentNote: TRAINING,
  },
  {
    name: "me.training_done",
    description: "Say one finished a course.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: saidDoneSchema,
    changes: "one",
    action: at("people/own-training-actions", "saidDoneAction"),
    agent: false,
    agentNote: TRAINING,
  },
  {
    name: "goals.set",
    description: "Set a goal for people.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setGoalSpec),
    changes: "many",
    action: at("people/goal-actions", "setGoalAction"),
    agent: false,
    agentNote: GOALS,
  },
  {
    name: "goals.edit",
    description: "Change a goal.",
    kind: "write",
    audience: "manager",
    ...fromSpec(editGoalSpec),
    changes: "one",
    action: at("people/goal-actions", "editGoalAction"),
    agent: false,
    agentNote: GOALS,
  },
  {
    name: "goals.decide",
    description: "Approve, turn down, finish or drop a goal.",
    kind: "write",
    audience: "manager",
    ...fromSpec(decideGoalSpec),
    changes: "one",
    action: at("people/goal-actions", "decideGoalAction"),
    agent: false,
    agentNote: GOALS,
  },
  {
    name: "goals.progress",
    description: "Record progress on somebody's goal.",
    kind: "write",
    audience: "manager",
    ...fromSpec(goalProgressSpec),
    changes: "one",
    action: at("people/goal-actions", "goalProgressAction"),
    agent: false,
    agentNote: GOALS,
  },
  {
    name: "me.goal_propose",
    description: "Propose a goal for oneself.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: proposeGoalSchema,
    changes: "one",
    action: at("people/own-goal-actions", "proposeGoalAction"),
    agent: false,
    agentNote: GOALS,
  },
  {
    name: "me.goal_withdraw",
    description: "Take back a goal proposal.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: withdrawGoalSchema,
    changes: "one",
    action: at("people/own-goal-actions", "withdrawGoalAction"),
    agent: false,
    agentNote: GOALS,
  },
  {
    name: "me.goal_progress",
    description: "Record progress on one's own goal.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: progressSchema,
    changes: "one",
    action: at("people/own-goal-actions", "ownGoalProgressAction"),
    agent: false,
    agentNote: GOALS,
  },
  {
    name: "reviews.save_form",
    description: "Build or change a review form.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveReviewFormSpec),
    changes: "one",
    action: at("people/review-actions", "saveReviewFormAction"),
    agent: false,
    agentNote: REVIEWS,
  },
  {
    name: "reviews.archive_form",
    description: "Archive a review form.",
    kind: "write",
    audience: "manager",
    ...fromSpec(archiveReviewFormSpec),
    changes: "one",
    action: at("people/review-actions", "archiveReviewFormAction"),
    agent: false,
    agentNote: REVIEWS,
  },
  {
    name: "reviews.start_round",
    description: "Start a review round.",
    kind: "write",
    audience: "manager",
    ...fromSpec(startRoundSpec),
    changes: "many",
    action: at("people/review-actions", "startRoundAction"),
    agent: false,
    agentNote: REVIEWS,
  },
  {
    name: "reviews.add_people",
    description: "Add people to a review round.",
    kind: "write",
    audience: "manager",
    ...fromSpec(addReviewPeopleSpec),
    changes: "many",
    action: at("people/review-actions", "addReviewPeopleAction"),
    agent: false,
    agentNote: REVIEWS,
  },
  {
    name: "reviews.manager_review",
    description: "Write or share the manager's review.",
    kind: "write",
    audience: "manager",
    ...fromSpec(managerReviewSpec),
    changes: "one",
    action: at("people/review-actions", "managerReviewAction"),
    agent: false,
    agentNote: REVIEWS,
  },
  {
    name: "reviews.note",
    description: "Close, cancel or add a note to a review.",
    kind: "write",
    audience: "manager",
    ...fromSpec(reviewNoteSpec),
    changes: "one",
    action: at("people/review-actions", "reviewNoteAction"),
    agent: false,
    agentNote: REVIEWS,
  },
  {
    name: "me.review_self",
    description: "Write one's own self-review.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: selfReviewSchema,
    changes: "one",
    action: at("people/own-review-actions", "selfReviewAction"),
    agent: false,
    agentNote: REVIEWS,
  },
  {
    name: "me.review_sign",
    description: "Sign one's own review.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: signReviewSchema,
    changes: "one",
    action: at("people/own-review-actions", "signReviewAction"),
    agent: false,
    agentNote: REVIEWS,
  },
  {
    name: "credentials.remind",
    description:
      "Reminds people to renew expired or expiring certificates, by window, type or name, by inbox and email.",
    kind: "write",
    audience: "manager",
    ...fromSpec(remindCertificatesSpec),
    changes: "many",
    // Only Lira's card writes through this name; the direct action refuses (lira/certificate-actions).
    action: at("lira/certificate-actions", "liraRemindCertificatesAction"),
    preview: previewRemindCertificates,
    agent: true,
  },
  {
    name: "certificates.remind",
    description: "Remind to renew, from People > Certificates or an employee's page.",
    kind: "write",
    audience: "manager",
    ...fromSpec(remindCertificatesSpec),
    changes: "many",
    action: at("people/certificate-actions", "remindCertificatesAction"),
    preview: previewRemindCertificates,
    agent: false,
    agentNote:
      "The screens' button. Lira reminds with credentials.remind, a card that runs the same spec after finding the certificates by window, type and name and pinning them.",
  },
  {
    name: "certificate_types.create",
    description: "Adds a certificate or licence type in Settings > Certificates.",
    kind: "write",
    audience: "manager",
    ...fromSpec(createCertificateTypeSpec),
    changes: "one",
    action: at("people/certificate-actions", "createCertificateTypeAction"),
    agent: false,
    agentNote: CERTIFICATE_SETUP,
  },
  {
    name: "certificate_types.update",
    description: "Changes a certificate type's name, sector, warning days and what it needs.",
    kind: "write",
    audience: "manager",
    ...fromSpec(updateCertificateTypeSpec),
    changes: "one",
    action: at("people/certificate-actions", "updateCertificateTypeAction"),
    agent: false,
    agentNote: CERTIFICATE_SETUP,
  },
  {
    name: "certificate_types.archive",
    description: "Archives a certificate type, or brings it back.",
    kind: "write",
    audience: "manager",
    ...fromSpec(archiveCertificateTypeSpec),
    changes: "one",
    action: at("people/certificate-actions", "archiveCertificateTypeAction"),
    agent: false,
    agentNote: CERTIFICATE_SETUP,
  },
  {
    name: "certificate_types.add_preset",
    description: "Adds a sector's starter list of certificate types, to edit.",
    kind: "write",
    audience: "manager",
    ...fromSpec(addCertificatePresetSpec),
    changes: "many",
    action: at("people/certificate-actions", "addCertificatePresetAction"),
    agent: false,
    agentNote: CERTIFICATE_SETUP,
  },
  {
    name: "certificate_types.add_role",
    description: "Says a post role needs a certificate type, so the rota warns.",
    kind: "write",
    audience: "manager",
    ...fromSpec(addRoleRequirementSpec),
    changes: "one",
    action: at("people/certificate-actions", "addRoleRequirementAction"),
    agent: false,
    agentNote: CERTIFICATE_SETUP,
  },
  {
    name: "certificate_types.remove_role",
    description: "Removes a post role's need for a certificate type.",
    kind: "write",
    audience: "manager",
    ...fromSpec(removeRoleRequirementSpec),
    changes: "one",
    action: at("people/certificate-actions", "removeRoleRequirementAction"),
    agent: false,
    agentNote: CERTIFICATE_SETUP,
  },
  {
    name: "certificates.start_upload",
    description: "Starts the upload of a certificate's file for an employee.",
    kind: "write",
    audience: "manager",
    ...fromSpec(startCertificateUploadSpec),
    changes: "none",
    action: at("people/certificate-actions", "startCertificateUploadAction"),
    agent: false,
    agentNote: CERTIFICATE_FILE,
  },
  {
    name: "certificates.add",
    description: "Adds an employee's certificate or licence, with its number and file.",
    kind: "write",
    audience: "manager",
    ...fromSpec(addCertificateSpec),
    changes: "one",
    action: at("people/certificate-actions", "addCertificateAction"),
    agent: false,
    agentNote: CERTIFICATE_FILE,
  },
  {
    name: "certificates.remove",
    description: "Removes a certificate recorded in error, with the reason; kept in the history.",
    kind: "write",
    audience: "manager",
    ...fromSpec(removeCertificateSpec),
    changes: "one",
    action: at("people/certificate-actions", "removeCertificateAction"),
    agent: false,
    agentNote:
      "Removing a certificate stays on the employee's page, where the person sees the record and gives the reason (Claude default under the owner's delegation, 4 Dec 2026).",
  },
  {
    name: "certificates.confirm",
    description:
      "Confirms a worker's own certificate upload after checking it; it replaces the one before.",
    kind: "write",
    audience: "manager",
    ...fromSpec(confirmCertificateSpec),
    changes: "one",
    action: at("people/certificate-actions", "confirmCertificateAction"),
    agent: false,
    agentNote: CERTIFICATE_CHECK,
  },
  {
    name: "certificates.reject",
    description: "Rejects a worker's own certificate upload, with the reason the worker sees.",
    kind: "write",
    audience: "manager",
    ...fromSpec(rejectCertificateSpec),
    changes: "one",
    action: at("people/certificate-actions", "rejectCertificateAction"),
    agent: false,
    agentNote: CERTIFICATE_CHECK,
  },
  {
    name: "certificates.open_file",
    description: "Opens a certificate's file for 60 seconds, and audits it.",
    kind: "read",
    audience: "manager",
    roles: CERTIFICATE_READERS,
    input: null,
    changes: "none",
    action: at("people/certificate-actions", "certificateFileLinkAction"),
    agent: false,
    agentNote: CERTIFICATE_FILE,
  },
  {
    name: "certificates.reveal_number",
    description: "Shows a certificate's number in full, and audits it.",
    kind: "read",
    audience: "manager",
    roles: ["owner", "super_admin", "hr"],
    input: null,
    changes: "none",
    action: at("people/certificate-actions", "revealCertificateNumber"),
    agent: false,
    agentNote: REVEAL,
  },
  {
    name: "me.certificate_start_upload",
    description: "A worker starts the upload of their own certificate's file.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: null,
    changes: "none",
    action: at("people/own-certificate-actions", "startOwnCertificateUploadAction"),
    agent: false,
    agentNote: "Worker app only.",
  },
  {
    name: "me.certificate_add",
    description: "A worker adds or renews their own certificate or licence.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: null,
    changes: "one",
    action: at("people/own-certificate-actions", "addOwnCertificateAction"),
    agent: false,
    agentNote: "Worker app only.",
  },
  {
    name: "me.certificate_open_file",
    description: "A worker opens their own certificate's file for 60 seconds.",
    kind: "read",
    audience: "worker",
    roles: [],
    input: null,
    changes: "none",
    action: at("people/own-certificate-actions", "ownCertificateFileLinkAction"),
    agent: false,
    agentNote: "Worker app only.",
  },
  // -------------------------------------------------------------------------
  // Patrol rounds and missed patrols (slice L2.11, decision 30)
  // -------------------------------------------------------------------------
  {
    name: "patrols.missed",
    description:
      "Lists sites' patrol rounds part done or missed over 1 to 31 nights (default last night), checkpoints by name.",
    kind: "read",
    audience: "manager",
    roles: PATROL_SCORERS,
    input: patrolsMissedInput,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }, input) =>
      loadMissedPatrols(supabase, organisationId, patrolsMissedInput.parse(input)),
    agent: true,
  },
  {
    name: "patrols.set_schedule",
    description:
      "Sets a site's patrol rounds from a date (default tomorrow): nights, window, a round every N minutes, checkpoints.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setPatrolScheduleSpec),
    changes: "many",
    // Only Lira's card writes through this name; the direct action refuses (lira/patrol-actions).
    action: at("lira/patrol-actions", "liraSetPatrolScheduleAction"),
    preview: previewSetPatrolSchedule,
    agent: true,
  },
  {
    name: "patrols.save_schedule",
    description: "Saves a site's patrol rounds from the site page's Patrol rounds form.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setPatrolScheduleSpec),
    changes: "many",
    action: at("workforce/patrol-actions", "savePatrolScheduleAction"),
    preview: previewSetPatrolSchedule,
    agent: false,
    agentNote:
      "The site page's form. Lira sets rounds with patrols.set_schedule, a card that runs the same spec after finding the site and checkpoints by name and pinning the rounds it showed.",
  },
  {
    name: "patrols.stop_schedule",
    description: "Stops a site's patrol rounds after a last day, from the site page.",
    kind: "write",
    audience: "manager",
    ...fromSpec(stopPatrolScheduleSpec),
    changes: "many",
    action: at("workforce/patrol-actions", "stopPatrolScheduleAction"),
    agent: false,
    agentNote:
      "Stopping a site's rounds stays on the site page, where the person sees the rounds it ends (Claude default under the owner's delegation, 3 Dec 2026).",
  },
  {
    name: "attendance.live_board",
    description:
      "Shows who is on site, late, a no-show, starting in 2 hours or clocked out today, by worker and site.",
    kind: "read",
    audience: "manager",
    roles: BOARD_READERS,
    input: boardInputSchema,
    changes: "none",
    action: at("workforce/board-actions", "attendanceBoardAction"),
    // Lira gets the board without phone numbers, not even the last four digits: it never
    // dials anyone (security review L1).
    read: async ({ supabase, organisationId }) => {
      const board = await loadAttendanceBoard(supabase, organisationId);
      return {
        ...board,
        rows: board.rows.map((row) => ({ ...row, phone: null, phoneLast4: null })),
      };
    },
    agent: true,
  },
  {
    name: "me.published_shifts",
    description:
      "A worker reads their own published shifts between two days, with the post and site names.",
    kind: "read",
    audience: "worker",
    roles: [],
    input: myShiftsInput,
    changes: "none",
    action: null,
    read: async ({ supabase }, input) => {
      const { from, to } = myShiftsInput.parse(input);
      return loadMyPublishedShifts(supabase, from, to);
    },
    agent: false,
    agentNote: "Worker app only.",
  },
  {
    name: "consents.summary",
    description: "Counts active workers who read the location and selfie notices for clock-in.",
    kind: "read",
    audience: "manager",
    roles: CONSENT_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => loadConsentsSummary(supabase, organisationId),
    agent: true,
  },

  // -------------------------------------------------------------------------
  // Clients and contacts (business/actions.ts, slice 2.1)
  // -------------------------------------------------------------------------
  {
    name: "clients.summary",
    description: "Counts the company's clients: active, archived, needing details, and sites.",
    kind: "read",
    audience: "manager",
    roles: CLIENT_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => loadClientsSummary(supabase, organisationId),
    agent: true,
  },
  {
    name: "clients.list",
    description: "Lists clients with their status, site count and primary billing email.",
    kind: "read",
    audience: "manager",
    roles: CLIENT_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => listClients(supabase, organisationId),
    agent: true,
  },
  {
    name: "clients.create",
    description: "Adds a client with its billing details and, optionally, a billing contact.",
    kind: "write",
    audience: "manager",
    ...fromSpec(createClientSpec),
    changes: "many",
    action: at("business/actions", "createClientAction"),
    preview: previewCreateClient,
    agent: true,
  },
  {
    name: "clients.update",
    description:
      "Changes a client's name, registered name, RC number, TIN, address, terms or notes.",
    kind: "write",
    audience: "manager",
    ...fromSpec(updateClientSpec),
    changes: "one",
    action: at("business/actions", "updateClientAction"),
    preview: previewUpdateClient,
    agent: true,
  },
  {
    name: "clients.set_status",
    description: "Archives a client, or restores an archived one.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setClientStatusSpec),
    changes: "one",
    action: at("business/actions", "setClientStatusAction"),
    preview: previewSetClientStatus,
    agent: true,
  },
  {
    name: "clients.set_tax",
    description:
      "Sets whether a client deducts WHT and whether it pays the VAT to the tax authority.",
    kind: "money",
    audience: "manager",
    ...fromSpec(setClientTaxSpec),
    changes: "one",
    action: at("business/actions", "setClientTaxAction"),
    preview: previewSetClientTax,
    agent: false,
    agentNote: "Changes what payments are expected to carry (kind money): kept to people.",
  },
  {
    name: "clients.quick_add",
    description: "Adds a client with its billing email and a first site, as in company setup.",
    kind: "write",
    audience: "manager",
    ...fromSpec(quickAddClientSpec),
    changes: "many",
    action: at("business/actions", "quickAddClientAction"),
    preview: previewQuickAddClient,
    agent: true,
  },
  {
    name: "contacts.add",
    description: "Adds a billing, approver or operations contact to a client.",
    kind: "write",
    audience: "manager",
    ...fromSpec(addContactSpec),
    changes: "many",
    action: at("business/actions", "addContactAction"),
    preview: previewAddContact,
    agent: true,
  },
  {
    name: "contacts.update",
    description: "Changes a contact's name, email or phone, or makes them the primary.",
    kind: "write",
    audience: "manager",
    ...fromSpec(updateContactSpec),
    changes: "many",
    action: at("business/actions", "updateContactAction"),
    preview: previewUpdateContact,
    agent: true,
  },
  {
    name: "contacts.remove",
    description: "Removes a contact from a client; the next contact of that role becomes primary.",
    kind: "write",
    audience: "manager",
    ...fromSpec(removeContactSpec),
    changes: "many",
    action: at("business/actions", "removeContactAction"),
    preview: previewRemoveContact,
    agent: true,
  },

  // -------------------------------------------------------------------------
  // Sites, geofences and checkpoints (sites/actions.ts, slice 2.2)
  // -------------------------------------------------------------------------
  {
    name: "sites.summary",
    description: "Counts active sites, those without a geofence or address, and their checkpoints.",
    kind: "read",
    audience: "manager",
    roles: CLIENT_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => loadSitesSummary(supabase, organisationId),
    agent: true,
  },
  {
    name: "sites.without_geofence",
    description:
      "Lists active sites and offices with no geofence yet, by client, with a link to each.",
    kind: "read",
    audience: "manager",
    roles: CLIENT_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => listSitesWithoutGeofence(supabase, organisationId),
    agent: true,
  },
  // Role parity ops manager: a site's patrol round and a client's contacts, by name.
  {
    name: "checkpoints.for_site",
    description:
      "Lists a site's or office's active checkpoints in round order, by name, never their QR codes.",
    kind: "read",
    audience: "manager",
    roles: CLIENT_READERS,
    input: siteNameInput,
    changes: "none",
    action: null,
    read: checkpointsForSite,
    agent: true,
  },
  {
    name: "contacts.for_client",
    description:
      "Lists a client's active contacts by role and which is primary, never their email or phone.",
    kind: "read",
    audience: "manager",
    roles: CLIENT_READERS,
    input: clientNameInput,
    changes: "none",
    action: null,
    read: contactsForClient,
    agent: true,
  },
  {
    name: "sites.create",
    description: "Adds a site to a client with its address, state and landmark.",
    kind: "write",
    audience: "manager",
    ...fromSpec(createSiteSpec),
    changes: "one",
    action: at("sites/actions", "createSiteAction"),
    preview: previewCreateSite,
    agent: true,
  },
  // Slice 6.11: the company's own offices (Head office and branches).
  {
    name: "offices.list",
    description:
      "Lists the company's own offices (Head office first) with their address, geofence and checkpoints.",
    kind: "read",
    audience: "manager",
    roles: CLIENT_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => listOffices(supabase, organisationId),
    agent: true,
  },
  {
    name: "offices.create",
    description: "Adds a branch office beside Head office, with its address, state and landmark.",
    kind: "write",
    audience: "manager",
    ...fromSpec(createOfficeSpec),
    changes: "one",
    action: at("sites/actions", "createOfficeAction"),
    preview: previewCreateOffice,
    agent: true,
  },
  {
    name: "sites.update",
    description: "Changes a site's name, address, state or landmark.",
    kind: "write",
    audience: "manager",
    ...fromSpec(updateSiteSpec),
    changes: "one",
    action: at("sites/actions", "updateSiteAction"),
    preview: previewUpdateSite,
    agent: true,
  },
  {
    name: "sites.set_geofence",
    description:
      "Sets a site's geofence: a pin with a radius of 25 to 2,000 m, or a drawn outline.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setGeofenceSpec),
    changes: "one",
    action: at("sites/actions", "setGeofenceAction"),
    preview: previewSetGeofence,
    agent: true,
  },
  {
    name: "sites.set_status",
    description: "Archives a site, or restores an archived one.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setSiteStatusSpec),
    changes: "one",
    action: at("sites/actions", "setSiteStatusAction"),
    preview: previewSetSiteStatus,
    agent: true,
  },
  {
    name: "checkpoints.add",
    description: "Adds a QR checkpoint at the end of a site's patrol round.",
    kind: "write",
    audience: "manager",
    ...fromSpec(addCheckpointSpec),
    changes: "one",
    action: at("sites/actions", "addCheckpointAction"),
    preview: previewAddCheckpoint,
    agent: true,
  },
  {
    name: "checkpoints.rename",
    description: "Renames a site's QR checkpoint.",
    kind: "write",
    audience: "manager",
    ...fromSpec(renameCheckpointSpec),
    changes: "one",
    action: at("sites/actions", "renameCheckpointAction"),
    preview: previewRenameCheckpoint,
    agent: true,
  },
  {
    name: "checkpoints.move",
    description: "Moves a checkpoint one place earlier or later in the site's patrol round.",
    kind: "write",
    audience: "manager",
    ...fromSpec(moveCheckpointSpec),
    changes: "many",
    action: at("sites/actions", "moveCheckpointAction"),
    preview: previewMoveCheckpoint,
    agent: true,
  },
  {
    name: "checkpoints.retire",
    description: "Retires a checkpoint for good; its history stays and its code stops counting.",
    kind: "write",
    audience: "manager",
    ...fromSpec(retireCheckpointSpec),
    changes: "one",
    action: at("sites/actions", "retireCheckpointAction"),
    preview: previewRetireCheckpoint,
    agent: true,
  },
  {
    name: "checkpoints.rotate_qr",
    description: "Gives a checkpoint a new QR code so the old printout stops working.",
    kind: "write",
    audience: "manager",
    ...fromSpec(rotateCheckpointQrSpec),
    changes: "one",
    action: at("sites/actions", "rotateCheckpointQrAction"),
    agent: false,
    agentNote: "Voids the code posted at the site until a new sheet is printed: kept to people.",
  },
  // -------------------------------------------------------------------------
  // Contracts, rate cards and WHT (business/contract-actions.ts, slice 2.4)
  // -------------------------------------------------------------------------
  {
    name: "contracts.summary",
    description:
      "Counts contracts by status, and those with no rate card or a rate change scheduled.",
    kind: "read",
    audience: "manager",
    roles: CONTRACT_READERS,
    input: null,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }) =>
      loadContractsSummary(
        supabase,
        organisationId,
        await organisationToday(supabase, organisationId),
      ),
    agent: true,
  },
  {
    name: "contracts.list",
    description: "Lists contracts with their client, type, status, dates and rate card versions.",
    kind: "read",
    audience: "manager",
    roles: CONTRACT_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => listContracts(supabase, organisationId),
    agent: true,
  },
  {
    name: "contracts.create",
    description: "Adds a draft contract for a client with its type, dates, terms, VAT and sites.",
    kind: "write",
    audience: "manager",
    ...fromSpec(createContractSpec),
    changes: "many",
    action: at("business/contract-actions", "createContractAction"),
    preview: previewCreateContract,
    agent: true,
  },
  {
    name: "contracts.update",
    description: "Changes a draft contract's terms, dates and sites.",
    kind: "write",
    audience: "manager",
    ...fromSpec(updateContractSpec),
    changes: "many",
    action: at("business/contract-actions", "updateContractAction"),
    preview: previewUpdateContract,
    agent: true,
  },
  {
    name: "rate_cards.save_draft",
    description: "Saves the rate card of a draft contract, replacing what was there.",
    kind: "money",
    audience: "manager",
    ...fromSpec(saveDraftRateCardSpec),
    changes: "many",
    action: at("business/contract-actions", "saveDraftRateCardAction"),
    preview: previewSaveDraftRateCard,
    agent: false,
    agentNote: RATES,
  },
  {
    name: "rate_cards.add_version",
    description: "Changes a contract's rates from a date; the current rates end the day before.",
    kind: "money",
    audience: "manager",
    ...fromSpec(addRateCardVersionSpec),
    changes: "many",
    action: at("business/contract-actions", "addRateCardVersionAction"),
    preview: previewAddRateCardVersion,
    agent: true,
  },
  {
    name: "rate_cards.cancel_version",
    description: "Cancels a rate change that hasn't started and reopens the rates before it.",
    kind: "money",
    audience: "manager",
    ...fromSpec(cancelRateCardVersionSpec),
    changes: "many",
    action: at("business/contract-actions", "cancelRateCardVersionAction"),
    agent: false,
    agentNote: RATES,
  },
  {
    name: "rate_cards.propose_uplift",
    description:
      "Works out a percent rate change on a live contract from a future day, old and new rate per line; changes nothing.",
    kind: "read",
    audience: "manager",
    roles: CONTRACT_EDITORS,
    input: upliftInput,
    changes: "none",
    action: null,
    read: (ctx, input) => upliftSummary(ctx, upliftInput.parse(input ?? {})),
    agent: true,
  },
  // -------------------------------------------------------------------------
  // Contract documents (business/contract-document-actions.ts, slice 2.6)
  // -------------------------------------------------------------------------
  {
    name: "contract_documents.summary",
    description:
      "Counts documents on file by kind, and active contracts with no signed contract on file.",
    kind: "read",
    audience: "manager",
    roles: CONTRACT_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => loadContractDocumentsSummary(supabase, organisationId),
    agent: true,
  },
  {
    name: "contract_documents.list",
    description: "Lists a contract's documents: kind, title, file name, size and who uploaded it.",
    kind: "read",
    audience: "manager",
    roles: CONTRACT_READERS,
    input: contractIdInput,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }, input) =>
      listContractDocuments(supabase, organisationId, (input as { contractId: string }).contractId),
    agent: true,
  },
  {
    name: "contract_documents.open",
    description: "Makes a 60-second link that opens or downloads one document on file.",
    kind: "read",
    audience: "manager",
    roles: CONTRACT_READERS,
    input: documentIdInput,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }, input) =>
      contractDocumentLink(supabase, organisationId, (input as { documentId: string }).documentId),
    agent: false,
    agentNote: OPEN_FILE,
  },
  {
    name: "contract_documents.start_upload",
    description: "Starts a document upload on a contract and returns where the file goes.",
    kind: "write",
    audience: "manager",
    ...fromSpec(startContractDocumentSpec),
    changes: "one",
    action: at("business/contract-document-actions", "startContractDocumentUpload"),
    agent: false,
    agentNote: FILES,
  },
  {
    name: "contract_documents.confirm_upload",
    description: "Checks an uploaded document's type from its bytes and puts it on file.",
    kind: "write",
    audience: "manager",
    ...fromSpec(confirmContractDocumentSpec),
    changes: "one",
    action: at("business/contract-document-actions", "confirmContractDocumentUpload"),
    agent: false,
    agentNote: FILES,
  },
  {
    name: "contract_documents.remove",
    description: "Marks a contract document removed with a reason; its file stops opening.",
    kind: "write",
    audience: "manager",
    ...fromSpec(removeContractDocumentSpec),
    changes: "one",
    action: at("business/contract-document-actions", "removeContractDocumentAction"),
    preview: previewRemoveContractDocument,
    agent: true,
  },

  // -------------------------------------------------------------------------
  // Ready to bill and recorded jobs (business/invoicing, slice 6.1)
  // -------------------------------------------------------------------------
  {
    name: "unbilled.summary",
    description:
      "Totals work not yet billed up to a day by client, with held-out units and the days with no rate agreed yet.",
    kind: "read",
    audience: "manager",
    roles: UNBILLED_READERS,
    input: unbilledInput,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }, input) => {
      const { upTo, clientIds } = unbilledInput.parse(input ?? {});
      const today = await organisationToday(supabase, organisationId);
      const queue = await loadUnbilledQueue(supabase, organisationId, {
        upTo: upTo && upTo <= today ? upTo : defaultUpTo(today),
        billToToday: false,
        ...(clientIds ? { clientIds } : {}),
      });
      return summariseQueue(queue);
    },
    agent: true,
  },
  {
    name: "jobs.record",
    description:
      "Records a completed job on a live per job contract: day, site, job rate, quantity and description.",
    kind: "money",
    audience: "manager",
    ...fromSpec(recordJobSpec),
    changes: "one",
    action: at("business/invoicing/job-actions", "recordJobAction"),
    preview: previewRecordJob,
    agent: true,
  },
  {
    name: "jobs.cancel",
    description: "Cancels a recorded job that is not on an invoice, with a reason.",
    kind: "money",
    audience: "manager",
    ...fromSpec(cancelJobSpec),
    changes: "one",
    action: at("business/invoicing/job-actions", "cancelJobAction"),
    agent: false,
    agentNote: RECORD_JOB,
  },

  // -------------------------------------------------------------------------
  // Headcount (business/headcount-actions.ts, slice 2.5)
  // -------------------------------------------------------------------------
  {
    name: "headcount.summary",
    description:
      "Counts headcount rows and shifts a week, and the contracts with rows that have no rate.",
    kind: "read",
    audience: "manager",
    roles: CONTRACT_READERS,
    input: null,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }) =>
      loadHeadcountSummary(
        supabase,
        organisationId,
        await organisationToday(supabase, organisationId),
      ),
    agent: true,
  },
  {
    name: "headcount.for_contract",
    description:
      "Lists a contract's headcount by site with shifts a week, the weekly total and rows with no rate.",
    kind: "read",
    audience: "manager",
    roles: CONTRACT_READERS,
    input: contractIdSchema,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }, input) => {
      const { contractId } = contractIdSchema.parse(input);
      const { contract, lines, siteNames } = await loadHeadcountContext(
        supabase,
        organisationId,
        contractId,
      );
      if (!contract) return null;
      return {
        status: contract.status,
        sites: Object.fromEntries(siteNames),
        week: contractWeek(contract, lines, await organisationToday(supabase, organisationId)),
      };
    },
    agent: true,
  },
  {
    name: "headcount.add",
    description:
      "Adds a post to a draft contract's headcount: site, role, band, days, hours and people.",
    kind: "write",
    audience: "manager",
    ...fromSpec(addHeadcountSpec),
    changes: "one",
    action: at("business/headcount-actions", "addHeadcountAction"),
    preview: previewAddHeadcount,
    agent: true,
  },
  {
    name: "headcount.update",
    description: "Changes one headcount row of a draft contract.",
    kind: "write",
    audience: "manager",
    ...fromSpec(updateHeadcountSpec),
    changes: "one",
    action: at("business/headcount-actions", "updateHeadcountAction"),
    preview: previewUpdateHeadcount,
    agent: true,
  },
  {
    name: "headcount.remove",
    description: "Removes one headcount row from a draft contract.",
    kind: "write",
    audience: "manager",
    ...fromSpec(removeHeadcountSpec),
    changes: "one",
    action: at("business/headcount-actions", "removeHeadcountAction"),
    preview: previewRemoveHeadcount,
    agent: true,
  },

  // -------------------------------------------------------------------------
  // Activation, posts and required shifts (business/activation-actions.ts, slice 2.7)
  // -------------------------------------------------------------------------
  {
    name: "contracts.activate",
    description:
      "Makes a draft contract live: checks it, then opens a post and rota requirement per headcount row.",
    kind: "write",
    audience: "manager",
    ...fromSpec(activateContractSpec),
    changes: "many",
    action: at("business/activation-actions", "activateContractAction"),
    preview: previewActivateContract,
    agent: true,
  },
  {
    name: "contracts.start_without_rates",
    description: "Makes a draft contract with no rate card live; its days wait for a price.",
    kind: "write",
    audience: "manager",
    ...fromSpec(startWithoutRatesSpec),
    changes: "many",
    action: at("business/rates-waiting-actions", "startWithoutRatesAction"),
    agent: false,
    agentNote: BEFORE_RATES,
  },
  {
    name: "roster.start_client_rota",
    description:
      "Starts a client's rota from its site, shift times and how many people, before rates are agreed.",
    kind: "write",
    audience: "manager",
    ...fromSpec(startRotaSpec),
    changes: "many",
    action: at("business/rates-waiting-actions", "startRotaAction"),
    agent: false,
    agentNote: BEFORE_RATES,
  },
  {
    name: "rate_cards.agree",
    description:
      "Records the first rates of a contract that started without any; each worked day takes the price for its date.",
    kind: "money",
    audience: "manager",
    ...fromSpec(agreeRatesSpec),
    changes: "many",
    action: at("business/rates-waiting-actions", "agreeRatesAction"),
    agent: false,
    agentNote: BEFORE_RATES,
  },
  {
    name: "contracts.change_pay_way",
    description:
      "Changes how a client pays, by month, shift, hour or visit, while no rate is agreed.",
    kind: "write",
    audience: "manager",
    ...fromSpec(changePayWaySpec),
    changes: "many",
    action: at("business/rates-waiting-actions", "changePayWayAction"),
    agent: false,
    agentNote: BEFORE_RATES,
  },
  {
    name: "rate_cards.take_back",
    description:
      "Takes back rates agreed after the work started, while no draft or invoice has used them.",
    kind: "money",
    audience: "manager",
    ...fromSpec(takeBackRatesSpec),
    changes: "many",
    action: at("business/rates-waiting-actions", "takeBackRatesAction"),
    agent: false,
    agentNote: BEFORE_RATES,
  },
  {
    name: "billing.write_off_days",
    description: "Marks worked days with no agreed price as not to be billed, with a reason.",
    kind: "money",
    audience: "manager",
    ...fromSpec(writeOffDaysSpec),
    changes: "many",
    action: at("business/rates-waiting-actions", "writeOffDaysAction"),
    agent: false,
    agentNote: BEFORE_RATES,
  },
  {
    name: "billing.undo_write_off",
    description: "Puts days marked as not to be billed back, with a reason.",
    kind: "money",
    audience: "manager",
    ...fromSpec(undoWriteOffSpec),
    changes: "many",
    action: at("business/rates-waiting-actions", "undoWriteOffAction"),
    agent: false,
    agentNote: BEFORE_RATES,
  },
  {
    name: "contracts.end",
    description:
      "Ends a live contract on a last day, closing its posts, rota requirements and rate card.",
    kind: "write",
    audience: "manager",
    ...fromSpec(endContractSpec),
    changes: "many",
    action: at("business/activation-actions", "endContractAction"),
    preview: previewEndContract,
    agent: false,
    agentNote: GO_LIVE,
  },
  {
    name: "posts.for_contract",
    description:
      "Lists a live contract's posts with the site, days, hours and people required in force today.",
    kind: "read",
    audience: "manager",
    roles: POST_READERS,
    input: contractIdSchema,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }, input) => {
      const { contractId } = contractIdSchema.parse(input);
      return loadPosts(
        supabase,
        organisationId,
        contractId,
        await organisationToday(supabase, organisationId),
      );
    },
    agent: true,
  },
  {
    name: "required_shifts.summary",
    description:
      "Counts the shifts and people required over the next 7 days, at clients' sites and offices.",
    kind: "read",
    audience: "manager",
    roles: POST_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => loadRequiredShiftsSummary(supabase, organisationId),
    agent: true,
  },

  // -------------------------------------------------------------------------
  // Changes to a live contract (business/live-changes-actions.ts, slice 2.8)
  // -------------------------------------------------------------------------
  {
    name: "posts.change_requirement",
    description:
      "Changes a live post's people, days or hours from a date, closing the version in force the day before.",
    kind: "write",
    audience: "manager",
    ...fromSpec(changeRequirementSpec),
    changes: "many",
    action: at("business/live-changes-actions", "changeRequirementAction"),
    preview: previewChangeRequirement,
    agent: true,
  },
  {
    name: "posts.cancel_requirement_change",
    description:
      "Cancels a scheduled headcount change on a live post before it starts; the version before it runs on.",
    kind: "write",
    audience: "manager",
    ...fromSpec(cancelRequirementChangeSpec),
    changes: "many",
    action: at("business/live-changes-actions", "cancelRequirementChangeAction"),
    preview: previewCancelRequirementChange,
    agent: false,
    agentNote: LIVE_CHANGE,
  },
  {
    name: "posts.add",
    description:
      "Adds a post to a live contract from a date, with its days, hours and people (and its site when asked).",
    kind: "write",
    audience: "manager",
    ...fromSpec(addPostSpec),
    changes: "many",
    action: at("business/live-changes-actions", "addPostAction"),
    preview: previewAddPost,
    agent: true,
  },
  {
    name: "posts.close",
    description:
      "Closes a live post after its last day staffed, with a reason; later scheduled changes are removed.",
    kind: "write",
    audience: "manager",
    ...fromSpec(closePostSpec),
    changes: "many",
    action: at("business/live-changes-actions", "closePostAction"),
    preview: previewClosePost,
    agent: true,
  },
  {
    name: "posts.history",
    description:
      "Shows every requirement version of one post and the changes made to it (reasons left out).",
    kind: "read",
    audience: "manager",
    roles: CONTRACT_READERS,
    input: postIdSchema,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }, input) => {
      const { postId } = postIdSchema.parse(input);
      const detail = await loadPostDetail(supabase, organisationId, postId);
      // Closing reasons and notes stay with people: the agent gets what changed and when.
      return detail && { ...detail, changes: detail.changes.map((c) => ({ ...c, reason: null })) };
    },
    agent: true,
  },

  // -------------------------------------------------------------------------
  // Office posts (sites/office-posts-actions.ts, slice HO.2): never billed, screen only
  // -------------------------------------------------------------------------
  {
    name: "office_posts.add",
    description:
      "Adds a post at one of the company's offices from a date, with its days, hours and people; never billed.",
    kind: "write",
    audience: "manager",
    ...fromSpec(addOfficePostSpec),
    changes: "many",
    action: at("sites/office-posts-actions", "addOfficePostAction"),
    agent: false,
    agentNote: OFFICE_POSTS,
  },
  {
    name: "office_posts.change_requirement",
    description: "Changes an office post's days, hours and people from a later date.",
    kind: "write",
    audience: "manager",
    ...fromSpec(changeOfficePostSpec),
    changes: "many",
    action: at("sites/office-posts-actions", "changeOfficePostAction"),
    agent: false,
    agentNote: OFFICE_POSTS,
  },
  {
    name: "office_posts.close",
    description: "Closes an office post after its last day staffed, with a reason.",
    kind: "write",
    audience: "manager",
    ...fromSpec(closeOfficePostSpec),
    changes: "many",
    action: at("sites/office-posts-actions", "closeOfficePostAction"),
    agent: false,
    agentNote: OFFICE_POSTS,
  },
  {
    name: "office_posts.cancel_requirement_change",
    description:
      "Cancels an office post's scheduled change of hours before it starts; the version before it runs on.",
    kind: "write",
    audience: "manager",
    ...fromSpec(cancelOfficeChangeSpec),
    changes: "many",
    action: at("sites/office-posts-actions", "cancelOfficeChangeAction"),
    agent: false,
    agentNote: OFFICE_POSTS,
  },

  // -------------------------------------------------------------------------
  // Roster (workforce/roster-actions.ts, slice 3.2)
  // -------------------------------------------------------------------------
  {
    name: "roster.week",
    description:
      "Shows one site's rota for a week: each post's people required and assigned per day, and the uncovered shifts.",
    kind: "read",
    audience: "manager",
    roles: ROSTER_SITE_ROLES,
    input: rosterWeekInput,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }, input) => {
      const { siteId, weekStart } = rosterWeekInput.parse(input);
      const [today, settings, sites] = await Promise.all([
        organisationToday(supabase, organisationId),
        loadRosterSettings(supabase, organisationId),
        loadRosterSites(supabase, organisationId),
      ]);
      // Slice HO.2: only a site the person rosters (HR and line managers: offices).
      if (!sites.some((s) => s.id === siteId)) {
        throw new MutationError("forbidden", "That site's rota isn't one you manage.");
      }
      const { week } = await loadRosterWeek(
        supabase,
        organisationId,
        siteId,
        mondayOf(weekStart ?? today),
        settings.timeZone,
      );
      return week;
    },
    agent: true,
  },
  {
    name: "roster.summary",
    description:
      "Counts the shifts required, covered and open for a week, per site (this week unless a week is given).",
    kind: "read",
    audience: "manager",
    roles: ROSTER_SITE_ROLES,
    input: rosterSummaryInput,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }, input) => {
      const { weekStart } = rosterSummaryInput.parse(input ?? {});
      const today = await organisationToday(supabase, organisationId);
      return loadRosterSummary(supabase, organisationId, today, weekStart);
    },
    agent: true,
  },
  {
    name: "roster.suggestions",
    description:
      "Ranks who could cover one post on a day: mapped and under the weekly hours first; skips approved leave, marks pending.",
    kind: "read",
    audience: "manager",
    roles: ROSTER_SITE_ROLES,
    input: rosterSuggestionsInput,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId, viewer }, input) => {
      const { postId, date } = rosterSuggestionsInput.parse(input);
      const [settings, shifts, sites] = await Promise.all([
        loadRosterSettings(supabase, organisationId),
        loadRequiredShifts(supabase, organisationId, date, date),
        loadRosterSites(supabase, organisationId),
      ]);
      const shift = shifts.find((s) => s.postId === postId);
      // Slice HO.2: only at a site the person rosters (HR and line managers: offices).
      const site = shift && sites.find((s) => s.id === shift.siteId);
      if (!shift || !site) return { required: false, suggestions: [] };
      const own = viewer ? await loadOwnWorkerIds(supabase, organisationId, viewer.userId) : [];
      const candidates = await loadRosterCandidates(
        supabase,
        organisationId,
        mondayOf(date),
        site,
        own,
      );
      const ranked = rankCandidates(
        {
          postId,
          siteId: shift.siteId,
          date,
          startsAt: shift.startsAt,
          endsAt: shift.endsAt,
          weekStart: mondayOf(date),
        },
        candidates.workers,
        candidates.booked,
        {
          weeklyStandardMinutes: settings.weeklyStandardMinutes,
          timeZone: settings.timeZone,
          leave: candidates.leave,
        },
      );
      return { required: true, suggestions: ranked.filter((s) => s.eligible).slice(0, 10) };
    },
    agent: true,
  },
  {
    name: "roster.assign",
    description:
      "Assigns one employee to a post on a day; refused for leavers, approved leave, closed posts, full or overlapping shifts.",
    kind: "write",
    audience: "manager",
    ...fromSpec(assignShiftSpec),
    changes: "one",
    action: at("workforce/roster-actions", "assignShiftAction"),
    // Slice L2.7 (decision 29): a one-row card.
    preview: previewRosterAssign,
    agent: true,
  },
  // Lira decision 28, "Fill tomorrow's gaps": one card lists each open place on a day with the
  // roster's top suggestion; the person unticks rows; Confirm assigns the ticked rows only, each
  // through roster.assign's own spec, after checking each row again. The action refuses: only the
  // card writes.
  {
    name: "roster.fill_gaps",
    description:
      "Assigns the rota's suggested person to each open shift on a day, for the rows the person keeps ticked.",
    kind: "write",
    audience: "manager",
    ...fromSpec(fillGapsSpec),
    changes: "many",
    action: at("workforce/roster-actions", "fillGapsAction"),
    preview: previewFillGaps,
    agent: true,
  },
  // Slice L2.19 (rotation patterns): the roster fills ahead from each worker's rotation. One list
  // shows each person's shifts and skipped days; the person unticks anyone; Confirm assigns the
  // ticked people's shifts only, each through roster.assign's own spec, after checking each row.
  {
    name: "roster.apply_rotations",
    description:
      "Assigns each worker's rotation shifts for the next 1 to 6 weeks, for the people left ticked.",
    kind: "write",
    audience: "manager",
    ...fromSpec(applyRotationsSpec),
    changes: "many",
    action: at("workforce/rotation-actions", "applyRotationsAction"),
    preview: previewApplyRotations,
    agent: true,
  },
  {
    name: "roster.rotations",
    description:
      "Lists who is on a rotation pattern now or from a coming date: name, pattern, post and site, and the dates.",
    kind: "read",
    audience: "manager",
    roles: ROTATION_READERS,
    input: rotationsReadInput,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }, input) =>
      loadRotationsRead(supabase, organisationId, rotationsReadInput.parse(input ?? {})),
    agent: true,
  },
  {
    name: "rotations.add_pattern",
    description: "Adds a rotation pattern (a cycle of day, night and off days) on Settings.",
    kind: "write",
    audience: "manager",
    ...fromSpec(createPatternSpec),
    changes: "one",
    action: at("workforce/rotation-actions", "createPatternAction"),
    agent: false,
    agentNote:
      "Patterns are set up on Settings > Rotation patterns, where the person sees the cycle (Claude default under the owner's delegation, 4 Dec 2026).",
  },
  {
    name: "rotations.archive_pattern",
    description: "Archives a rotation pattern; rotations already on it stay.",
    kind: "write",
    audience: "manager",
    ...fromSpec(archivePatternSpec),
    changes: "one",
    action: at("workforce/rotation-actions", "archivePatternAction"),
    agent: false,
    agentNote: "Screen only, with the patterns list in view.",
  },
  {
    name: "rotations.set_worker",
    description:
      "Puts an employee on a rotation pattern from a date, with an anchor date and the post (and night post).",
    kind: "write",
    audience: "manager",
    ...fromSpec(setWorkerRotationSpec),
    changes: "many",
    action: at("workforce/rotation-actions", "setWorkerRotationAction"),
    agent: false,
    agentNote:
      "Set on the worker page, where the person sees the pattern and the pay effect (Claude default under the owner's delegation, 4 Dec 2026). Lira applies rotations to the roster with roster.apply_rotations.",
  },
  {
    name: "rotations.stop_worker",
    description: "Stops an employee's rotation after a last day; shifts already made stay.",
    kind: "write",
    audience: "manager",
    ...fromSpec(stopWorkerRotationSpec),
    changes: "many",
    action: at("workforce/rotation-actions", "stopWorkerRotationAction"),
    agent: false,
    agentNote: "Screen only, on the worker page.",
  },
  {
    name: "roster.remove_assignment",
    description:
      "Takes an employee off a shift, with an optional reason; the assignment is kept, marked removed.",
    kind: "write",
    audience: "manager",
    ...fromSpec(removeAssignmentSpec),
    changes: "one",
    action: at("workforce/roster-actions", "removeAssignmentAction"),
    // Slice L2.7 (decision 29): a one-row card, with the reason ("Sick") on it.
    preview: previewRosterRemove,
    agent: true,
  },
  {
    name: "roster.copy_last_week",
    description:
      "Copies last week's assignments at a site into this week, listing every one it can't copy and why.",
    kind: "write",
    audience: "manager",
    ...fromSpec(copyLastWeekSpec),
    changes: "many",
    action: at("workforce/roster-actions", "copyLastWeekAction"),
    preview: previewCopyWeek,
    // Slice L2.5, owner decision 3: a Lira card from this preview.
    agent: true,
  },
  {
    name: "roster.publication_status",
    description:
      "Says whether a site's week is published, which version and when, and which post-days changed since.",
    kind: "read",
    audience: "manager",
    roles: ROSTER_SITE_ROLES,
    input: publishRosterSchema,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }, input) => {
      const { siteId, weekStart } = publishRosterSchema.parse(input);
      return loadPublicationStatus(supabase, organisationId, siteId, weekStart);
    },
    agent: true,
  },
  // Slice 3.4: shared clock-in tablets. Set up on screen only.
  {
    name: "tablets.switch",
    description: "Switches clock-in on a shared tablet on or off for the company.",
    kind: "write",
    audience: "manager",
    ...fromSpec(tabletSwitchSpec),
    changes: "many",
    action: at("tablet/manage-actions", "saveTabletSwitchAction"),
    agent: false,
    agentNote: "Tablets are set up on screen.",
  },
  {
    name: "tablets.add",
    description: "Adds a shared clock-in tablet to a site and shows its one-time code.",
    kind: "write",
    audience: "manager",
    ...fromSpec(addTabletSpec),
    changes: "many",
    action: at("tablet/manage-actions", "addTabletAction"),
    agent: false,
    agentNote: "The one-time code is shown on screen only.",
  },
  {
    name: "tablets.switch_off",
    description: "Switches off a shared clock-in tablet for good.",
    kind: "write",
    audience: "manager",
    ...fromSpec(switchOffTabletSpec),
    changes: "many",
    action: at("tablet/manage-actions", "switchOffTabletAction"),
    agent: false,
    agentNote: "Tablets are set up on screen.",
  },
  // Slice 3.1: shift swaps and open shifts.
  {
    name: "shift_swaps.settings",
    description: "Switches shift swaps on or off and sets the notice needed.",
    kind: "write",
    audience: "manager",
    ...fromSpec(swapSettingsSpec),
    changes: "many",
    action: at("workforce/shift-swap-actions", "saveSwapSettingsAction"),
    agent: false,
    agentNote: "Offering, taking and approving shifts is done on screen by the people involved.",
  },
  {
    name: "shift_swaps.post_open",
    description: "Posts a shift that still needs someone for workers to ask for.",
    kind: "write",
    audience: "manager",
    ...fromSpec(postOpenShiftSpec),
    changes: "many",
    action: at("workforce/shift-swap-actions", "postOpenShiftAction"),
    agent: false,
    agentNote: "Offering, taking and approving shifts is done on screen by the people involved.",
  },
  {
    name: "shift_swaps.take_down",
    description: "Takes down an offered or open shift.",
    kind: "write",
    audience: "manager",
    ...fromSpec(takeDownOfferSpec),
    changes: "many",
    action: at("workforce/shift-swap-actions", "takeDownOfferAction"),
    agent: false,
    agentNote: "Offering, taking and approving shifts is done on screen by the people involved.",
  },
  {
    name: "shift_swaps.decide",
    description: "Approves or declines a worker's request for a shift; approving changes the rota.",
    kind: "write",
    audience: "manager",
    ...fromSpec(decideShiftClaimSpec),
    changes: "many",
    action: at("workforce/shift-swap-actions", "decideShiftClaimAction"),
    agent: false,
    agentNote: "Offering, taking and approving shifts is done on screen by the people involved.",
  },
  {
    name: "me.offer_shift",
    description: "A worker offers their own shift to give away or swap.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: offerShiftSchema,
    changes: "many",
    action: at("workforce/shift-swap-worker-actions", "offerShiftAction"),
    agent: false,
    agentNote: "Offering, taking and approving shifts is done on screen by the people involved.",
  },
  {
    name: "me.take_back_shift",
    description: "A worker takes back a shift they offered.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: offerIdSchema,
    changes: "many",
    action: at("workforce/shift-swap-worker-actions", "takeBackShiftAction"),
    agent: false,
    agentNote: "Offering, taking and approving shifts is done on screen by the people involved.",
  },
  {
    name: "me.ask_for_shift",
    description: "A worker asks for an offered or open shift.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: claimShiftSchema,
    changes: "many",
    action: at("workforce/shift-swap-worker-actions", "askForShiftAction"),
    agent: false,
    agentNote: "Offering, taking and approving shifts is done on screen by the people involved.",
  },
  {
    name: "me.answer_swap",
    description: "A worker accepts or refuses a swap for their offered shift.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: answerSwapSchema,
    changes: "many",
    action: at("workforce/shift-swap-worker-actions", "answerSwapAction"),
    agent: false,
    agentNote: "Offering, taking and approving shifts is done on screen by the people involved.",
  },
  {
    name: "me.take_back_request",
    description: "A worker takes back a request for a shift.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: claimIdSchema,
    changes: "many",
    action: at("workforce/shift-swap-worker-actions", "takeBackRequestAction"),
    agent: false,
    agentNote: "Offering, taking and approving shifts is done on screen by the people involved.",
  },
  {
    name: "roster.publish",
    description:
      "Publishes a site's week as the next version and tells each worker whose shifts are new or changed.",
    kind: "write",
    audience: "manager",
    ...fromSpec(publishRosterSpec),
    changes: "many",
    action: at("workforce/roster-actions", "publishRosterAction"),
    preview: previewPublishWeek,
    // Slice L2.5, owner decision 3: a Lira card that lists who is told, in the app and by email.
    agent: true,
  },
  {
    name: "roster.resend_notices",
    description:
      "Tells the workers the latest published version affected who have no message for it yet.",
    kind: "write",
    audience: "manager",
    ...fromSpec(resendPublishNoticesSpec),
    changes: "many",
    action: at("workforce/roster-actions", "resendPublishNoticesAction"),
    agent: false,
    agentNote:
      "Sends messages and emails to workers after a publish whose notices failed: kept to people, from the publish result. Role parity RP.HR-2: stays on the screen (worker emails beyond the approved payslip notices).",
  },

  // -------------------------------------------------------------------------
  // Leave setup and the company calendar (people/leave-setup-actions.ts, slice 4.1)
  // -------------------------------------------------------------------------
  {
    name: "leave.setup_summary",
    description:
      "Lists the leave types with today's days a year, scheduled changes, the working week and holiday counts.",
    kind: "read",
    audience: "manager",
    roles: CALENDAR_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => loadLeaveSetupSummary(supabase, organisationId),
    agent: true,
  },
  {
    name: "calendar.holidays",
    description: "Lists a year's public holidays, and the ones removed from it.",
    kind: "read",
    audience: "manager",
    roles: CALENDAR_READERS,
    input: holidayYearSchema,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }, input) => {
      const { year } = holidayYearSchema.parse(input);
      return loadHolidays(supabase, organisationId, year);
    },
    agent: true,
  },
  {
    name: "calendar.official_holidays",
    description:
      "Lists a year's official federal and state holidays, kept by Metalira, that statutory deadlines skip.",
    kind: "read",
    audience: "manager",
    roles: CALENDAR_READERS,
    input: holidayYearSchema,
    changes: "none",
    action: null,
    // Slice 5.9b: platform-wide reference data, read-only for every company.
    read: async ({ supabase }, input) => {
      const { year } = holidayYearSchema.parse(input);
      return loadOfficialHolidayYear(supabase, year);
    },
    agent: true,
  },
  {
    name: "calendar.add_holiday",
    description: "Adds a public holiday on a date; refused when that date is already a holiday.",
    kind: "write",
    audience: "manager",
    ...fromSpec(addHolidaySpec),
    changes: "one",
    action: at("people/leave-setup-actions", "addHolidayAction"),
    // Role parity RP.HR-2: a Lira card (src/server/lira/hr2-cards.ts) with its pay effect.
    preview: previewAddHolidayCard,
    agent: true,
  },
  {
    name: "calendar.remove_holiday",
    description: "Removes a public holiday; the row is kept, marked removed, with who and when.",
    kind: "write",
    audience: "manager",
    ...fromSpec(removeHolidaySpec),
    changes: "one",
    action: at("people/leave-setup-actions", "removeHolidayAction"),
    // Role parity RP.HR-2: a Lira card (src/server/lira/hr2-cards.ts) with its pay effect.
    preview: previewRemoveHolidayCard,
    agent: true,
  },
  {
    name: "calendar.copy_holidays",
    description:
      "Copies one year's holidays into another on the same dates, listing each one it can't copy.",
    kind: "write",
    audience: "manager",
    ...fromSpec(copyHolidaysSpec),
    changes: "many",
    action: at("people/leave-setup-actions", "copyHolidaysAction"),
    // Role parity RP.HR-2: a Lira card (src/server/lira/hr2-cards.ts) with its pay effect.
    preview: previewCopyHolidaysCard,
    agent: true,
  },
  {
    name: "calendar.set_work_week",
    description: "Sets the company's working days, which leave counts when a worker has no rota.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setWorkWeekSpec),
    changes: "one",
    action: at("people/leave-setup-actions", "setWorkWeekAction"),
    // Role parity RP.HR-2: a Lira card (src/server/lira/hr2-cards.ts); a conditional write.
    preview: previewSetWorkWeekCard,
    agent: true,
  },
  {
    name: "leave.create_type",
    description: "Adds a leave type of the company's own with its days a year from 1 January.",
    kind: "write",
    audience: "manager",
    ...fromSpec(createLeaveTypeSpec),
    changes: "one",
    action: at("people/leave-setup-actions", "createLeaveTypeAction"),
    // Role parity RP.HR-2: a Lira card (src/server/lira/hr2-cards.ts) with balances.
    preview: previewCreateLeaveTypeCard,
    agent: true,
  },
  {
    name: "leave.save_type",
    description:
      "Changes a leave type's name, counting, pay, certificate rule, minimum service or status.",
    kind: "write",
    audience: "manager",
    ...fromSpec(saveLeaveTypeSpec),
    changes: "one",
    action: at("people/leave-setup-actions", "saveLeaveTypeAction"),
    // Role parity RP.HR-2: a Lira card (src/server/lira/hr2-cards.ts); a conditional write.
    preview: previewSaveLeaveTypeCard,
    agent: true,
  },
  {
    name: "leave.set_rules",
    description:
      "Switches half-day leave on or off and chooses whether leave is given all at once each year or a share each month.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setLeaveRulesSpec),
    changes: "one",
    action: at("people/leave-setup-actions", "setLeaveRulesAction"),
    agent: false,
    agentNote: "Leave rules are a company setting, changed in Settings, Leave.",
  },
  {
    name: "leave.add_entitlement_version",
    description:
      "Changes a leave type's days a year, carry-over or pay from tomorrow or a future 1 January.",
    kind: "write",
    audience: "manager",
    ...fromSpec(addEntitlementVersionSpec),
    changes: "many",
    action: at("people/leave-setup-actions", "addEntitlementVersionAction"),
    // Role parity RP.HR-2: a Lira card (src/server/lira/hr2-cards.ts); a new dated version.
    preview: previewEntitlementCard,
    agent: true,
  },
  {
    name: "leave.apply_preset",
    description:
      "Applies leave preset A or B: adds its types and versions the days of those the company has.",
    kind: "write",
    audience: "manager",
    ...fromSpec(applyPresetSpec),
    changes: "many",
    action: at("people/leave-setup-actions", "applyPresetAction"),
    // Role parity RP.HR-2: a Lira card (src/server/lira/hr2-cards.ts).
    preview: previewPresetCard,
    agent: true,
  },

  // -------------------------------------------------------------------------
  // Billing settings (business/invoicing/billing-settings-actions.ts, slice 6.0)
  // -------------------------------------------------------------------------
  {
    name: "billing.settings_summary",
    description:
      "Gives the VAT rate in force, VAT registration, the next document numbers and reminder settings.",
    kind: "read",
    audience: "manager",
    roles: BILLING_SETTINGS_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => loadBillingSettingsSummary(supabase, organisationId),
    agent: true,
  },
  {
    name: "billing.add_vat_rate_version",
    description:
      "Adds a dated version of the company's VAT rate from tomorrow or later, with a reason.",
    kind: "money",
    audience: "manager",
    ...fromSpec(addVatVersionSpec),
    changes: "many",
    action: at("business/invoicing/billing-settings-actions", "addVatVersionAction"),
    preview: previewAddVatVersion,
    agent: false,
    agentNote:
      "Changes the VAT on every invoice issued from that date: kept to the owner or Finance, on the screen, on the accountant's advice.",
  },
  {
    name: "billing.confirm_accountant",
    description:
      "Records, once, that the company's accountant confirmed how the app handles VAT and WHT.",
    kind: "write",
    audience: "manager",
    ...fromSpec(confirmAccountantSpec),
    changes: "one",
    action: at("business/invoicing/billing-settings-actions", "confirmAccountantAction"),
    agent: false,
    agentNote: "A statement about the accountant's advice: only the owner can make it.",
  },
  {
    name: "billing.declare_small_business",
    description:
      "Records the company's dated yes or no to each of the three NTA 2025 small-business VAT conditions.",
    kind: "write",
    audience: "manager",
    ...fromSpec(declareSmallBusinessSpec),
    changes: "one",
    action: at("business/invoicing/billing-settings-actions", "declareSmallBusinessAction"),
    agent: false,
    agentNote:
      "A tax declaration that decides the VAT wording on client invoices: made by the owner, a super admin or Finance on the screen.",
  },
  {
    name: "billing.set_reminders",
    description: "Turns automatic invoice reminders on or off for the company, with a reason.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setRemindersSpec),
    changes: "one",
    action: at("business/invoicing/billing-settings-actions", "setRemindersAction"),
    agent: false,
    agentNote: "A billing setting: changed by the owner or Finance on the screen.",
  },
  {
    name: "contracts.set_vat_off_reason",
    description:
      "Sets why a standard contract with VAT switched off charges none: exempt supply, or another reason its invoices print.",
    kind: "money",
    audience: "manager",
    ...fromSpec(setContractVatOffSpec),
    changes: "one",
    action: at("business/invoicing/billing-settings-actions", "setContractVatOffAction"),
    agent: false,
    agentNote:
      "Decides the VAT wording printed on the client's invoices: a person checks it with the accountant.",
  },
  {
    name: "contracts.set_rebill_terms",
    description:
      "Sets a contract's markup on rebillable costs, and whether its materials are billed, from a date.",
    kind: "money",
    audience: "manager",
    ...fromSpec(setContractRebillTermsSpec),
    changes: "one",
    action: at("business/invoicing/rebill-terms-actions", "setContractRebillTermsAction"),
    agent: false,
    agentNote:
      "Decides what the client is charged on top of costs: a person agrees it with the client on the screen (slice 7.4).",
  },
  {
    name: "contracts.rebill_terms",
    description: "A contract's rebill terms, every dated version, oldest first.",
    kind: "read",
    audience: "manager",
    roles: REBILL_TERMS_READERS,
    input: contractIdInput,
    changes: "none",
    action: null,
    read: async (ctx, input) =>
      (
        await loadRebillTerms(
          ctx.supabase,
          ctx.organisationId,
          contractIdInput.parse(input).contractId,
        )
      ).map((t) => ({
        effectiveFrom: t.effectiveFrom,
        markupBps: t.markupBps,
        rebillMaterials: t.rebillMaterials,
      })),
    agent: false,
    agentNote: "Read on the contract page; Lira's billing reads come with slice 7.6.",
  },
  {
    name: "contracts.set_vat_treatment",
    description:
      "Sets a contract's VAT treatment: standard, exempt or zero-rated, with the exemption reference.",
    kind: "money",
    audience: "manager",
    ...fromSpec(setContractVatSpec),
    changes: "one",
    action: at("business/invoicing/billing-settings-actions", "setContractVatAction"),
    agent: false,
    agentNote:
      "Decides whether the client is charged VAT, on an exemption document: a person checks the reference.",
  },

  // -------------------------------------------------------------------------
  // Invoices (business/invoicing/invoice-actions.ts, slice 6.2)
  // -------------------------------------------------------------------------
  {
    name: "invoices.summary",
    description:
      "Counts draft, posted and overdue invoices with their totals; no contacts or line details.",
    kind: "read",
    audience: "manager",
    roles: INVOICE_READERS,
    input: null,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }) =>
      loadInvoiceSummary(
        supabase,
        organisationId,
        await organisationToday(supabase, organisationId),
      ),
    agent: true,
  },
  {
    name: "invoices.draft_from_unbilled",
    description:
      "Drafts one invoice per contract and billing period from the picked clients' work ready to bill.",
    kind: "write",
    audience: "manager",
    ...fromSpec(createDraftsSpec),
    changes: "many",
    action: at("business/invoicing/invoice-actions", "createDraftsAction"),
    preview: createDraftsPreview,
    agent: true,
  },
  {
    name: "invoices.refresh_draft",
    description:
      "Re-prices a draft invoice from current approved work, rates, VAT and client settings.",
    kind: "write",
    audience: "manager",
    ...fromSpec(refreshDraftSpec),
    changes: "many",
    action: at("business/invoicing/invoice-actions", "refreshDraftAction"),
    preview: refreshDraftPreview,
    agent: true,
  },
  {
    name: "invoices.add_manual_line",
    description:
      "Adds a one-off charge, reimbursable or disbursement line to a draft invoice, with a reason.",
    kind: "money",
    audience: "manager",
    ...fromSpec(addManualLineSpec),
    changes: "many",
    action: at("business/invoicing/invoice-actions", "addManualLineAction"),
    preview: addManualLinePreview,
    agent: false,
    agentNote: "Adds a charge the client pays: a person types the amount and the reason.",
  },
  {
    name: "invoices.remove_manual_line",
    description: "Removes a manual line from a draft invoice.",
    kind: "money",
    audience: "manager",
    ...fromSpec(removeManualLineSpec),
    changes: "many",
    action: at("business/invoicing/invoice-actions", "removeManualLineAction"),
    preview: removeManualLinePreview,
    agent: false,
    agentNote: "Changes what the client is charged: kept to a person on the screen.",
  },
  {
    name: "invoices.create_deposit",
    description:
      "Drafts an advance deposit invoice for a services company: a fixed amount or a percentage of a sum.",
    kind: "money",
    audience: "manager",
    ...fromSpec(createDepositSpec),
    changes: "one",
    action: at("business/invoicing/invoice-actions", "createDepositAction"),
    preview: createDepositPreview,
    agent: false,
    agentNote: "Charges the client a deposit: a person types the amount on the screen.",
  },
  {
    name: "invoices.deposit_from_credit",
    description:
      "Drafts a deposit invoice for an unmatched statement credit, dated the bank's value date.",
    kind: "money",
    audience: "manager",
    ...fromSpec(depositFromCreditSpec),
    changes: "one",
    action: at("business/invoicing/invoice-actions", "depositFromCreditAction"),
    preview: depositFromCreditPreview,
    agent: false,
    agentNote: "Turns money received into a tax invoice: kept to a person on the screen.",
  },
  {
    name: "invoices.add_deduction",
    description:
      "Deducts all or part of a posted deposit on a draft of its contract: VAT and WHT on the balance only.",
    kind: "money",
    audience: "manager",
    ...fromSpec(addDeductionSpec),
    changes: "many",
    action: at("business/invoicing/invoice-actions", "addDeductionAction"),
    preview: addDeductionPreview,
    agent: false,
    agentNote: "Changes what the client is charged: kept to a person on the screen.",
  },
  {
    name: "invoices.remove_deduction",
    description: "Removes a deposit deduction from a draft invoice.",
    kind: "money",
    audience: "manager",
    ...fromSpec(removeDeductionSpec),
    changes: "many",
    action: at("business/invoicing/invoice-actions", "removeDeductionAction"),
    preview: removeDeductionPreview,
    agent: false,
    agentNote: "Changes what the client is charged: kept to a person on the screen.",
  },
  {
    name: "invoices.discard_draft",
    description: "Discards a draft invoice with a reason; its work goes back to Ready to bill.",
    kind: "write",
    audience: "manager",
    ...fromSpec(discardDraftSpec),
    changes: "many",
    action: at("business/invoicing/invoice-actions", "discardDraftAction"),
    preview: discardDraftPreview,
    // Slice L2.8 (decision 21): a card, drafts only (a draft has no number), with a reason.
    agent: true,
  },
  {
    name: "invoices.post",
    description:
      "Posts a draft invoice: gives the next number, sets the issue and due dates and freezes it.",
    kind: "money",
    audience: "manager",
    ...fromSpec(postInvoiceSpec),
    changes: "many",
    action: at("business/invoicing/invoice-actions", "postInvoiceAction"),
    preview: postInvoicePreview,
    // Role parity Finance (owner, 3 Dec 2026): "post an invoice" is a money card
    // (LIRA_MONEY_CARDS): the draft and the bank account pinned, FP.3's post_invoice checks kept,
    // nothing emailed.
    agent: true,
  },
  // Invoice PDF and email (business/invoicing/invoice-actions.ts, slice 6.3)
  {
    name: "invoices.post_and_send",
    description:
      "Posts a draft invoice, makes its PDF and emails it to the client's billing contacts, from one preview.",
    kind: "money",
    audience: "manager",
    ...fromSpec(postAndSendSpec),
    changes: "many",
    action: at("business/invoicing/invoice-actions", "postAndSendAction"),
    preview: postAndSendPreview,
    agent: false,
    agentNote:
      "Posting and sending an invoice to a client is a person's decision (LIRA.md: never sends to clients or moves money).",
  },
  {
    name: "invoices.send",
    description:
      "Emails a posted invoice with its PDF and bank details to the client's billing contacts, copying the invoice email.",
    kind: "write",
    audience: "manager",
    ...fromSpec(sendInvoiceSpec),
    changes: "one",
    action: at("business/invoicing/invoice-actions", "sendInvoiceAction"),
    preview: sendInvoicePreview,
    agent: false,
    agentNote:
      "Email to a client carries the company's bank details and a demand for payment: a person sends it, on the screen.",
  },
  {
    name: "invoices.make_pdf",
    description: "Makes a posted invoice's PDF when making it after posting failed.",
    kind: "write",
    audience: "manager",
    ...fromSpec(makeInvoicePdfSpec),
    changes: "one",
    action: at("business/invoicing/invoice-actions", "makeInvoicePdfAction"),
    agent: false,
    agentNote: "The PDF prints the company's full account number: made on a person's request.",
  },
  {
    name: "invoices.pdf",
    description:
      "Opens a posted invoice's PDF through a 60-second link (owner, Finance, operations manager) and records it.",
    kind: "read",
    audience: "manager",
    ...fromSpec(downloadInvoicePdfSpec),
    changes: "none",
    action: at("business/invoicing/invoice-actions", "downloadInvoicePdfAction"),
    agent: false,
    agentNote:
      "The PDF holds the company's full bank account number; a person downloads it, never Lira.",
  },

  // -------------------------------------------------------------------------
  // Payroll rules (payroll/rule-sets-actions.ts, slice 5.0)
  // -------------------------------------------------------------------------
  {
    name: "payroll.rules_summary",
    description:
      "Names the payroll rule set in force, its start, whether the tax adviser confirmed it, and versions scheduled.",
    kind: "read",
    audience: "manager",
    roles: PAYROLL_RULES_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => loadPayrollRulesSummary(supabase, organisationId),
    agent: true,
  },
  {
    name: "payroll.add_rule_set_version",
    description:
      "Adds a dated version of the PAYE bands, reliefs, pension, NHF, levies and pay policy from tomorrow or later.",
    kind: "money",
    audience: "manager",
    ...fromSpec(addRuleSetVersionSpec),
    changes: "many",
    action: at("payroll/rule-sets-actions", "addRuleSetVersionAction"),
    preview: previewAddRuleSetVersion,
    agent: false,
    agentNote:
      "Changes how every payslip is worked out: kept to the owner or HR, on the screen, after the tax adviser's advice.",
  },
  {
    name: "payroll.confirm_rule_set",
    description:
      "Records, once, that the company's tax adviser confirmed a version of the payroll rules.",
    kind: "write",
    audience: "manager",
    ...fromSpec(confirmRuleSetSpec),
    changes: "one",
    action: at("payroll/rule-sets-actions", "confirmRuleSetAction"),
    agent: false,
    agentNote: "A statement about the tax adviser's advice: only the owner can make it.",
  },
  {
    name: "payroll.set_holiday_pay",
    description:
      "Sets the company's public-holiday pay multiplier on the overtime rate from tomorrow or later (default 1.0x).",
    kind: "money",
    audience: "manager",
    ...fromSpec(setHolidayPaySpec),
    changes: "one",
    action: at("payroll/leavers-actions", "setHolidayPayAction"),
    preview: previewSetPayrollHolidayPay,
    agent: false,
    agentNote:
      "Changes how holiday work is paid: a company decision under its contracts, kept to the owner or HR on the screen.",
  },

  // -------------------------------------------------------------------------
  // Timesheets (workforce/timesheet-actions.ts, slice 4.2)
  // -------------------------------------------------------------------------
  {
    name: "timesheets.summary",
    description:
      "Counts a pay period's timesheet days (pending, flagged, no-show, minutes) and names the workers with the most open days.",
    kind: "read",
    audience: "manager",
    roles: TIMESHEET_READERS,
    input: timesheetSummaryInput,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }, input) => {
      const { date } = timesheetSummaryInput.parse(input ?? {});
      return loadTimesheetSummary(supabase, organisationId, date);
    },
    agent: true,
  },
  {
    name: "timesheets.days",
    description:
      "Lists the timesheet days between two dates with their minutes, exceptions and status.",
    kind: "read",
    audience: "manager",
    roles: TIMESHEET_READERS,
    input: timesheetRangeInput,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }, input) => {
      const { from, to } = timesheetRangeInput.parse(input);
      const lines = await loadTimesheetLines(supabase, organisationId, from, to, 2000);
      return { summary: summariseLines(lines, { start: from, end: to }), days: lines };
    },
    agent: true,
  },
  {
    name: "timesheets.correct",
    description:
      "Corrects one timesheet day with a reason (clock-in, clock-out, minutes or one set aside); never your own day.",
    kind: "write",
    audience: "manager",
    ...fromSpec(addCorrectionSpec),
    changes: "one",
    // Lira's card only (TS.1 security review L4): the screen's form is `timesheets.adjust_hours`.
    action: at("lira/hr-actions", "liraCorrectTimesheetAction"),
    // Role parity RP.HR-2: a Lira card (src/server/lira/hr2-cards.ts): never one's own day, never a paid period.
    preview: previewCorrectionCard,
    agent: true,
  },
  {
    name: "timesheets.adjust_hours",
    description:
      "Adjusts one timesheet day's hours with a reason, both clock times at once included; never your own day.",
    kind: "write",
    audience: "manager",
    ...fromSpec(adjustHoursSpec),
    changes: "one",
    action: at("workforce/timesheet-actions", "addTimesheetCorrectionAction"),
    agent: false,
    agentNote: ADJUST_HOURS,
  },

  // -------------------------------------------------------------------------
  // Timesheet approval and Work Units (workforce/timesheet-approval-actions.ts, slice 4.3)
  // -------------------------------------------------------------------------
  {
    name: "timesheets.review",
    description:
      "Counts a pay period's days to decide, clean, flagged, disputed and approved, with approved work made and billable.",
    kind: "read",
    audience: "manager",
    roles: TIMESHEET_READERS,
    input: periodInput,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }, input) => {
      const { period } = periodInput.parse(input ?? {});
      return loadReviewSummary(supabase, organisationId, period);
    },
    agent: true,
  },
  {
    name: "timesheets.approve",
    description:
      "Approves one timesheet day; on a post with minutes it records the day's approved work. Never your own day.",
    kind: "write",
    audience: "manager",
    ...fromSpec(approveLineSpec),
    changes: "many",
    action: at("workforce/timesheet-approval-actions", "approveTimesheetLineAction"),
    preview: previewApproveLine,
    // Role parity HR (owner decision 2, 3 Dec 2026): a decision card for one named day; the
    // person who confirms is the approver (LIRA_MANAGER_DECISION_CARDS).
    agent: true,
  },
  // Bulk approve (workforce/timesheet-bulk-actions.ts, slice U.2)
  {
    name: "timesheets.bulk_approve",
    description:
      "Approves up to 500 selected timesheet days; flagged days and any that fail a check are skipped and listed.",
    kind: "write",
    audience: "manager",
    ...fromSpec(bulkApproveTimesheetSpec),
    changes: "many",
    action: at("workforce/timesheet-bulk-actions", "bulkApproveTimesheetAction"),
    preview: previewBulkTimesheet,
    agent: false,
    agentNote: BULK_LIST,
  },
  {
    name: "timesheets.preview_bulk_approve",
    description:
      "Lists which selected timesheet days a bulk approve would approve, and which it skips and why.",
    kind: "read",
    audience: "manager",
    ...fromSpec(previewBulkTimesheetSpec),
    changes: "none",
    action: at("workforce/timesheet-bulk-actions", "previewBulkTimesheetAction"),
    agent: false,
    agentNote: BULK_LIST,
  },
  // Bulk adjust (workforce/timesheet-adjust-actions.ts, slice TS.1): screen only, no Lira card.
  {
    name: "timesheets.bulk_adjust",
    description:
      "Corrects up to 500 selected timesheet days with one reason; days that fail a check are skipped and listed.",
    kind: "write",
    audience: "manager",
    ...fromSpec(bulkAdjustSpec),
    changes: "many",
    action: at("workforce/timesheet-adjust-actions", "bulkAdjustTimesheetAction"),
    agent: false,
    agentNote: BULK_ADJUST,
  },
  {
    name: "timesheets.preview_bulk_adjust",
    description:
      "Lists the hours now and after for selected timesheet days a bulk adjust would correct, and which it skips and why.",
    kind: "read",
    audience: "manager",
    ...fromSpec(previewBulkAdjustSpec),
    changes: "none",
    action: at("workforce/timesheet-adjust-actions", "previewBulkAdjustTimesheetAction"),
    agent: false,
    agentNote: BULK_ADJUST,
  },
  // Bulk reopen (workforce/timesheet-reopen-actions.ts, slice TS.3): screen only, no Lira card.
  {
    name: "timesheets.bulk_reopen",
    description:
      "Reopens up to 500 selected approved timesheet days with one reason; days that fail a check are skipped and listed.",
    kind: "write",
    audience: "manager",
    ...fromSpec(bulkReopenSpec),
    changes: "many",
    action: at("workforce/timesheet-reopen-actions", "bulkReopenTimesheetAction"),
    agent: false,
    agentNote: BULK_REOPEN,
  },
  {
    name: "timesheets.preview_bulk_reopen",
    description:
      "Lists the selected timesheet days a bulk reopen would reopen, by worker and site, and which it skips and why.",
    kind: "read",
    audience: "manager",
    ...fromSpec(previewBulkReopenSpec),
    changes: "none",
    action: at("workforce/timesheet-reopen-actions", "previewBulkReopenTimesheetAction"),
    agent: false,
    agentNote: BULK_REOPEN,
  },
  {
    name: "timesheets.record_break",
    description:
      "Records whether a break was taken on one timesheet day, with its minutes and a reason. Never your own day.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setLineBreakSpec),
    changes: "one",
    action: at("workforce/work-rules-actions", "setLineBreakAction"),
    agent: false,
    agentNote: "A break record changes what a day pays, so a person enters it on Timesheets.",
  },
  {
    name: "settings.set_work_rules",
    description:
      "Sets the company's break, rest, shift length and overtime rules from a future date.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setWorkRulesSpec),
    changes: "one",
    action: at("workforce/work-rules-actions", "setWorkRulesAction"),
    agent: false,
    agentNote: "Pay rules are set by a person, in Settings, Breaks and overtime.",
  },
  {
    name: "timesheets.reject",
    description:
      "Rejects one timesheet day with a reason and tells the worker. Never your own day.",
    kind: "write",
    audience: "manager",
    ...fromSpec(rejectLineSpec),
    changes: "one",
    action: at("workforce/timesheet-approval-actions", "rejectTimesheetLineAction"),
    preview: previewRejectLine,
    // Role parity HR (owner decision 2, 3 Dec 2026): a decision card for one named day.
    agent: true,
  },
  {
    name: "timesheets.approve_clean",
    description:
      "Approves the clean days of a pay period at once and lists the rest by name for a person to decide.",
    kind: "write",
    audience: "manager",
    ...fromSpec(approveCleanSpec),
    changes: "many",
    action: at("workforce/timesheet-approval-actions", "approveCleanTimesheetLinesAction"),
    preview: previewApproveClean,
    agent: false,
    agentNote: APPROVE_TIMESHEET,
  },
  {
    name: "timesheets.reopen",
    description:
      "Reopens an approved or rejected day with a reason, cancelling its approved work so it can be decided again.",
    kind: "write",
    audience: "manager",
    ...fromSpec(reopenLineSpec),
    changes: "many",
    action: at("workforce/timesheet-approval-actions", "reopenTimesheetLineAction"),
    agent: false,
    agentNote: APPROVE_TIMESHEET,
  },
  {
    name: "timesheets.dispute",
    description:
      "Lets a worker say a day on their timesheet is wrong, with a reason, from the worker app.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: disputeLineSchema,
    changes: "many",
    action: at("workforce/timesheet-approval-actions", "disputeTimesheetLineAction"),
    preview: previewMyDispute,
    // Slice 9.7: worker Lira's card for the worker's own day; the worker presses Confirm and the
    // approver decides. Still the worker's own statement, never a decision.
    agent: true,
  },
  // Lira's fill-and-approve card (slice L2.7, owner's answers of 3 Dec 2026): reverses the Phase 4
  // rule for this one card only. Every day is shown with before and after hours; a person confirms.
  {
    name: "timesheets.fill_and_approve",
    description:
      "Fills incomplete days on the rota to the shift's hours with a reason, then approves them and the clean days.",
    kind: "write",
    audience: "manager",
    ...fromSpec(fillApproveSpec),
    changes: "many",
    action: at("workforce/timesheet-approval-actions", "fillAndApproveTimesheetsAction"),
    preview: previewFillApprove,
    // The owner's request of 3 Dec 2026 reverses APPROVE_TIMESHEET's Phase 4 rule for this one
    // card (docs/PHASE_4.md, docs/LIRA.md "Timesheet fill-and-approve"): a person still checks
    // every day on the card and confirms; the screen's single-day writes stay agent false.
    agent: true,
  },
  // Lira's strictly clean days card (slice L2.15, owner decision 44 of 3 Dec 2026): reverses
  // APPROVE_TIMESHEET's Phase 4 rule for this one card (docs/PHASE_4.md). Only days with no flag
  // at all, shown by site with the days left by reason; the database checks each day again at
  // Confirm and skips one that changed. The screen's "Approve N clean" stays agent false.
  {
    name: "timesheets.approve_clean_strict",
    description:
      "Approves only the timesheet days with no flag at all in a range, by site; flagged days stay for a person.",
    kind: "write",
    audience: "manager",
    ...fromSpec(strictCleanSpec),
    changes: "many",
    action: at("workforce/timesheet-approval-actions", "approveStrictCleanAction"),
    preview: previewStrictClean,
    agent: true,
  },
  // Lira's adjust-day card (owner's decision of 3 Dec 2026): a no-show (no clock-in) or other
  // day the person names is set to its rota hours with their reason, and approved only when
  // they asked. Whoever may correct the day on the screen; never their own day or a posted period.
  {
    name: "timesheets.adjust_day",
    description:
      "Sets one named employee's day to its rota hours, no overtime, with your reason; approves it only if you ask.",
    kind: "write",
    audience: "manager",
    ...fromSpec(adjustDaySpec),
    changes: "one",
    action: at("workforce/timesheet-approval-actions", "adjustTimesheetDayAction"),
    preview: previewAdjustDay,
    agent: true,
  },
  // -------------------------------------------------------------------------
  // Payroll inputs (payroll/inputs.ts, slice 5.1)
  // -------------------------------------------------------------------------
  {
    name: "payroll.inputs",
    description:
      "Counts a pay period's payroll inputs: workers by pay type, approved days and minutes, leave and holidays.",
    kind: "read",
    audience: "manager",
    roles: PAYROLL_READERS,
    input: periodInput,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }, input) => {
      const { period } = periodInput.parse(input ?? {});
      return loadPayInputsSummary(
        supabase,
        organisationId,
        period ?? (await organisationToday(supabase, organisationId)),
      );
    },
    // Counts only, no names or amounts (summarisePayInputs). docs/LIRA.md stage 2 decisions 6
    // and 14 replace PHASE_5 decision 8 for this read (L2.1).
    agent: true,
  },
  // -------------------------------------------------------------------------
  // The payroll run (payroll/run-actions.ts, slice 5.2)
  // -------------------------------------------------------------------------
  {
    name: "payroll.run_summary",
    description:
      "Counts payroll runs and gives the latest run's period, status, workers, open problems and totals.",
    kind: "read",
    audience: "manager",
    roles: PAYROLL_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => loadRunSummary(supabase, organisationId),
    agent: true,
  },
  {
    name: "payroll.payslip_explain",
    description:
      "Gives one payslip's step-by-step trace from Explain: how gross, pension, PAYE and net were worked out.",
    kind: "read",
    audience: "manager",
    roles: PAYROLL_READERS,
    input: payslipInput,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }, input) =>
      loadPayslipTrace(supabase, organisationId, payslipInput.parse(input).payslipId),
    agent: true,
  },
  // -------------------------------------------------------------------------
  // Lira's payroll checks (payroll/checks.ts, slice L2.4; docs/LIRA.md decisions 14, 15, 16, 23).
  // Counts, dates and the engine's own figures, with the names and staff IDs behind each count
  // (slice L2.R, owner decision B). A worker's pay is added next to their name only for a role
  // that sees pay on screen (`canReadPay`, decision C); the viewer comes from the session
  // (lira/reads/names.ts PAY_AWARE_READS). No personal numbers or contact details. Account
  // numbers are compared on the server; the model sees counts and the names in each group.
  // -------------------------------------------------------------------------
  {
    name: "payroll.readiness",
    description:
      "Names who a pay period needs: pending days, no bank, pay rate, RSA PIN, TIN, manager, joiners, leavers, not paid here.",
    kind: "read",
    audience: "manager",
    roles: PAYROLL_READERS,
    input: periodInput,
    changes: "none",
    action: null,
    // Names only: readiness carries no pay figure.
    read: ({ supabase, organisationId }, input) =>
      loadPayrollReadiness(supabase, organisationId, periodInput.parse(input ?? {}).period),
    agent: true,
  },
  {
    name: "payroll.minimum_wage_check",
    description:
      "Names monthly workers paid below the rule set's minimum-wage floor, with pay for pay roles, and the source note.",
    kind: "read",
    audience: "manager",
    roles: PAYROLL_READERS,
    input: periodInput,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId, viewer }, input) =>
      loadMinimumWageCheck(supabase, organisationId, periodInput.parse(input ?? {}).period, {
        seePay: viewerSeesPay(viewer),
      }),
    agent: true,
  },
  {
    name: "payroll.integrity_checks",
    description:
      "Names items to check in a run: paid with no approved day, a shared bank account, never signed in, no line manager.",
    kind: "read",
    audience: "manager",
    roles: PAYROLL_READERS,
    input: periodInput,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId, viewer }, input) =>
      loadIntegrityChecks(supabase, organisationId, periodInput.parse(input ?? {}).period, {
        seePay: viewerSeesPay(viewer),
        // Who never signed in: owner, HR and Finance only, from the session (security L2, #137).
        // CR.5: by packs, so a custom role holding HR or Finance counts.
        readSignInNames: viewer ? hasAnyPack(viewerAccess(viewer), SIGN_IN_NAME_READERS) : false,
      }),
    agent: true,
  },
  {
    name: "payroll.run_variance",
    description:
      "Says why a payroll run differs from the last posted one: who joined or left, days, overtime, adjustments, rules, totals.",
    kind: "read",
    audience: "manager",
    roles: PAYROLL_READERS,
    input: periodInput,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId, viewer }, input) =>
      loadRunVariance(supabase, organisationId, periodInput.parse(input ?? {}).period, {
        seePay: viewerSeesPay(viewer),
      }),
    agent: true,
  },
  {
    name: "payroll.create_run",
    description:
      "Prepares a pay period's payroll run with the rule set in force on its pay date and works out every payslip.",
    kind: "money",
    audience: "manager",
    ...fromSpec(createRunSpec),
    changes: "many",
    action: at("payroll/run-actions", "createRunAction"),
    preview: previewCreatePayrollRun,
    // docs/LIRA.md stage 2 decision 6 (slice L2.6) replaces PHASE_5 decision 8 for this one:
    // Lira may prepare a regular run as a card the person confirms. Figures from the engine only.
    agent: true,
  },
  // Off-cycle runs (payroll/run-actions.ts, slice 5.7b)
  {
    name: "payroll.create_off_cycle_run",
    description:
      "Prepares an off-cycle run for chosen workers (final pay, missed worker, correction or one-off) and works it out.",
    kind: "money",
    audience: "manager",
    ...fromSpec(createOffCycleRunSpec),
    changes: "many",
    action: at("payroll/run-actions", "createOffCycleRunAction"),
    preview: previewCreateOffCyclePayrollRun,
    // Slice L2.14 (owner, 3 Dec 2026, answer 9: "Lira prepares the final-pay run as a second
    // card"): a money card for a final-pay run only; its prepare step sets the reason. Approval,
    // the bank file and release stay with people, and the two-person rule applies.
    agent: true,
  },
  {
    name: "payroll.discard_off_cycle_run",
    description:
      "Discards an off-cycle draft with a reason: its draft payslips and one-off items are removed and nobody is paid by it.",
    kind: "money",
    audience: "manager",
    ...fromSpec(discardOffCycleRunSpec),
    changes: "many",
    action: at("payroll/run-actions", "discardOffCycleRunAction"),
    preview: previewDiscardOffCyclePayrollRun,
    agent: false,
    agentNote: NO_PAYROLL,
  },
  {
    name: "payroll.discard_regular_run",
    description:
      "Discards a regular draft never submitted, with a reason: its payslips, problems list and adjustments are removed.",
    kind: "money",
    audience: "manager",
    ...fromSpec(discardRegularRunSpec),
    changes: "many",
    action: at("payroll/run-actions", "discardRegularRunAction"),
    preview: previewDiscardRegularPayrollRun,
    // Slice PR.1 (owner, 13 Dec 2026): on screen only. Lira never discards a pay run.
    agent: false,
    agentNote: NO_PAYROLL,
  },
  // Slice 3.9 weekly pay: on screen only.
  {
    name: "payroll.weekly_switch",
    description: "Switch weekly pay on or off for the company.",
    kind: "write",
    audience: "manager",
    ...fromSpec(weeklyPaySwitchSpec),
    changes: "one",
    action: at("payroll/weekly-actions", "weeklyPaySwitchAction"),
    agent: false,
    agentNote: NO_PAYROLL,
  },
  // Slice 3.9 weekly pay: on screen only.
  {
    name: "payroll.weekly_person",
    description: "Pay a day or hourly worker by the week, or by the month again.",
    kind: "write",
    audience: "manager",
    ...fromSpec(weeklyPersonSpec),
    changes: "one",
    action: at("payroll/weekly-actions", "weeklyPersonAction"),
    agent: false,
    agentNote: NO_PAYROLL,
  },
  // Slice 3.9 weekly pay: on screen only.
  {
    name: "payroll.weekly_run",
    description: "Prepare a week's payroll run for weekly-paid people.",
    kind: "write",
    audience: "manager",
    ...fromSpec(weeklyRunSpec),
    changes: "many",
    action: at("payroll/weekly-actions", "weeklyRunAction"),
    agent: false,
    agentNote: NO_PAYROLL,
  },
  {
    name: "payroll.recalculate_run",
    description:
      "Works out a draft payroll run again from current pay rates, timesheets, leave and adjustments.",
    kind: "money",
    audience: "manager",
    ...fromSpec(recalculateRunSpec),
    changes: "many",
    action: at("payroll/run-actions", "recalculateRunAction"),
    preview: previewRecalculatePayrollRun,
    // Role parity Finance (owner, 3 Dec 2026): a money card on the regular draft only.
    agent: true,
  },
  {
    name: "payroll.add_adjustment",
    description:
      "Adds a one-off or recurring earning or deduction for one worker to a draft run, with a reason.",
    kind: "money",
    audience: "manager",
    ...fromSpec(addAdjustmentSpec),
    changes: "many",
    action: at("payroll/run-actions", "addAdjustmentAction"),
    preview: previewAddPayrollAdjustment,
    // Role parity Finance (owner, 3 Dec 2026): a money card on the regular draft only.
    agent: true,
  },
  {
    name: "payroll.carry_instalment",
    description:
      "Carries a recurring item's next instalment onto a draft run in the same series, so it is never paid twice.",
    kind: "money",
    audience: "manager",
    ...fromSpec(carryInstalmentSpec),
    changes: "many",
    action: at("payroll/run-actions", "carryInstalmentAction"),
    preview: previewCarryPayrollInstalment,
    agent: false,
    agentNote: NO_PAYROLL,
  },
  {
    name: "payroll.remove_adjustment",
    description:
      "Removes an earning or deduction from a draft run, with a reason, and recalculates.",
    kind: "money",
    audience: "manager",
    ...fromSpec(removeAdjustmentSpec),
    changes: "many",
    action: at("payroll/run-actions", "removeAdjustmentAction"),
    preview: previewRemovePayrollAdjustment,
    // Role parity Finance (owner, 3 Dec 2026): a money card on the regular draft only; never a
    // final-pay item or a correction.
    agent: true,
  },
  {
    name: "payroll.add_final_pay_item",
    description:
      "Adds pay in lieu of leave or notice, a gratuity or a redundancy payment to a leaver's final-pay draft, with a reason.",
    kind: "money",
    audience: "manager",
    ...fromSpec(addFinalPayItemSpec),
    changes: "many",
    action: at("payroll/leavers-actions", "addFinalPayItemAction"),
    preview: previewAddPayrollFinalPayItem,
    agent: false,
    agentNote: NO_PAYROLL,
  },
  // Slice LW.1 (employment lawyer, 4 Dec 2026, answer 5): set-off on a leaver's final pay.
  {
    name: "payroll.add_final_set_off",
    description:
      "Sets off a loan's or advance's remainder, or unreturned property, against a leaver's final pay under a signed agreement.",
    kind: "money",
    audience: "manager",
    ...fromSpec(finalSetOffSpec),
    changes: "many",
    action: at("payroll/set-off-actions", "addFinalSetOffAction"),
    preview: previewAddPayrollFinalSetOff,
    agent: false,
    agentNote: NO_PAYROLL,
  },
  {
    name: "payroll.start_set_off_upload",
    description: "Starts the upload of a worker's signed set-off agreement.",
    kind: "write",
    audience: "manager",
    ...fromSpec(startSetOffUploadSpec),
    changes: "none",
    action: at("payroll/set-off-actions", "startSetOffUploadAction"),
    agent: false,
    agentNote: SET_OFF_AGREEMENT_NOTE,
  },
  {
    name: "payroll.add_set_off_agreement",
    description:
      "Records a worker's signed agreement that a loan, advance or company property may be set off against their final pay.",
    kind: "money",
    audience: "manager",
    ...fromSpec(addSetOffAgreementSpec),
    changes: "one",
    action: at("payroll/set-off-actions", "addSetOffAgreementAction"),
    agent: false,
    agentNote: SET_OFF_AGREEMENT_NOTE,
  },
  {
    name: "payroll.void_set_off_agreement",
    description: "Voids a recorded set-off agreement, with the reason.",
    kind: "money",
    audience: "manager",
    ...fromSpec(voidSetOffAgreementSpec),
    changes: "one",
    action: at("payroll/set-off-actions", "voidSetOffAgreementAction"),
    agent: false,
    agentNote: SET_OFF_AGREEMENT_NOTE,
  },
  {
    name: "payroll.open_set_off_scan",
    description: "Opens a set-off agreement's scan for 60 seconds, and audits it.",
    kind: "read",
    audience: "manager",
    roles: PAYROLL_READERS,
    input: null,
    changes: "none",
    action: at("payroll/set-off-actions", "setOffScanLinkAction"),
    agent: false,
    agentNote: SET_OFF_AGREEMENT_NOTE,
  },
  {
    name: "payroll.acknowledge_anomalies",
    description:
      "Marks things as checked on a draft run, such as open timesheet days paid next run; ones to fix are fixed.",
    kind: "money",
    audience: "manager",
    ...fromSpec(acknowledgeSpec),
    changes: "many",
    action: at("payroll/run-actions", "acknowledgeAnomaliesAction"),
    preview: previewAcknowledgePayrollAnomalies,
    agent: false,
    agentNote: NO_PAYROLL,
  },
  {
    name: "payroll.submit_run",
    description:
      "Submits a draft run for approval once nothing is left to fix and everything is checked; emails Finance.",
    kind: "money",
    audience: "manager",
    ...fromSpec(submitRunSpec),
    changes: "many",
    action: at("payroll/run-actions", "submitRunAction"),
    preview: previewSubmitPayrollRun,
    // docs/LIRA.md stage 2 decision 6 (slice L2.6): Lira may submit a draft for approval as a
    // card; a different person approves on the screen, and Lira never approves or releases.
    agent: true,
  },
  {
    name: "payroll.return_run",
    description: "Finance or the owner returns a submitted run to HR as a draft, with a reason.",
    kind: "money",
    audience: "manager",
    ...fromSpec(returnRunSpec),
    changes: "many",
    action: at("payroll/run-actions", "returnRunAction"),
    preview: previewReturnPayrollRun,
    agent: false,
    agentNote:
      "A decision on a submitted payroll run is a person's (docs/PHASE_5.md decision 8), made on the screen.",
  },
  {
    name: "payroll.approve_run",
    description:
      "Finance or the owner approves a submitted run after re-checking its inputs, posting payslips and locking the period.",
    kind: "money",
    audience: "manager",
    ...fromSpec(approveRunSpec),
    changes: "many",
    action: at("payroll/run-actions", "approveRunAction"),
    preview: previewApprovePayrollRun,
    agent: false,
    agentNote:
      "Approving payroll is a second person's decision (docs/PHASE_5.md decision 8, rule 10), made on the screen; Lira never approves or releases payroll.",
  },
  // -------------------------------------------------------------------------
  // Reversal and corrections (payroll/reversal-actions.ts, slice 5.7a)
  // -------------------------------------------------------------------------
  {
    name: "payroll.reverse_run",
    description:
      "Finance or the owner asks for an approved, unreleased run to be reversed, with a reason; a second person approves it.",
    kind: "money",
    audience: "manager",
    ...fromSpec(reverseRunSpec),
    changes: "many",
    action: at("payroll/reversal-actions", "reverseRunAction"),
    preview: previewReversePayrollRun,
    agent: false,
    agentNote:
      "Reversing payroll is a person's decision with a reason (docs/PHASE_5.md decision 8, rule 5); Lira never reverses payroll.",
  },
  {
    name: "payroll.approve_reversal",
    description:
      "A second person approves a reversal: the run is reversed, its bank file and remittances voided, and its period reopened.",
    kind: "money",
    audience: "manager",
    ...fromSpec(approveReversalSpec),
    changes: "many",
    action: at("payroll/reversal-actions", "approveReversalAction"),
    preview: previewApprovePayrollReversal,
    agent: false,
    agentNote:
      "Approving a reversal is a second person's decision (rule 10), made on the screen; Lira never approves payroll.",
  },
  {
    name: "payroll.add_correction",
    description:
      "Adds an earning or deduction to a draft run that corrects a released payslip of the same worker, then recalculates.",
    kind: "money",
    audience: "manager",
    ...fromSpec(addPayrollCorrectionSpec),
    changes: "many",
    action: at("payroll/reversal-actions", "addCorrectionAction"),
    preview: previewAddPayrollCorrection,
    agent: false,
    agentNote: NO_PAYROLL,
  },
  // -------------------------------------------------------------------------
  // The bank file and release (payroll/payout-actions.ts, slice 5.4)
  // -------------------------------------------------------------------------
  {
    name: "payroll.bank_file_summary",
    description:
      "Gives the latest posted run's status and its bank file's control totals: workers paid, total and workers left out.",
    kind: "read",
    audience: "manager",
    roles: PAYROLL_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => loadPayoutSummary(supabase, organisationId),
    agent: true,
  },
  {
    name: "payroll.make_bank_file",
    description:
      "Makes an approved run's bank file, checking each account's last 4 digits; a new file voids the old with a reason.",
    kind: "money",
    audience: "manager",
    ...fromSpec(makeBankFileSpec),
    changes: "many",
    action: at("payroll/payout-actions", "makeBankFileAction"),
    preview: previewMakePayrollBankFile,
    agent: false,
    agentNote:
      "Lira never makes, downloads or releases a bank file (docs/PHASE_5.md decision 8; docs/LIRA.md: never moves money). It holds account numbers.",
  },
  {
    name: "payroll.download_bank_file",
    description:
      "Opens the run's current bank file for 60 seconds, for an owner or Finance; audited.",
    kind: "read",
    audience: "manager",
    roles: fromSpec(downloadBankFileSpec).roles,
    input: bankFileIdSchema,
    changes: "none",
    action: at("payroll/payout-actions", "downloadBankFileAction"),
    agent: false,
    agentNote:
      "The bank file holds account numbers (CLAUDE.md rule 9): only a person downloads it, on the screen.",
  },
  {
    name: "payroll.release_run",
    description:
      "Finance or the owner confirms an approved run's bank file went to the bank, releasing the run and its payslips.",
    kind: "money",
    audience: "manager",
    ...fromSpec(releaseRunSpec),
    changes: "many",
    action: at("payroll/payout-actions", "releaseRunAction"),
    preview: previewReleasePayrollRun,
    agent: false,
    agentNote:
      "Releasing payroll is a person's confirmation, never anyone who prepared the run (rule 10); Lira never releases payroll.",
  },
  // -------------------------------------------------------------------------
  // Supplementary payout files and carried deductions (payroll/payout-actions.ts, slice 5.7c)
  // -------------------------------------------------------------------------
  {
    name: "payroll.make_supplementary_file",
    description:
      "Makes a bank file for workers a released run's file left out, once their bank details are in force.",
    kind: "money",
    audience: "manager",
    ...fromSpec(makeSupplementSpec),
    changes: "many",
    action: at("payroll/payout-actions", "makeSupplementAction"),
    preview: previewMakePayrollSupplement,
    agent: false,
    agentNote:
      "Lira never makes, downloads or confirms a bank file (docs/PHASE_5.md decision 8; docs/LIRA.md: never moves money). It holds account numbers.",
  },
  {
    name: "payroll.download_supplementary_file",
    description:
      "Opens a supplementary bank file for 60 seconds, for an owner or Finance; audited.",
    kind: "read",
    audience: "manager",
    roles: fromSpec(downloadSupplementSpec).roles,
    input: supplementIdSchema,
    changes: "none",
    action: at("payroll/payout-actions", "downloadSupplementAction"),
    agent: false,
    agentNote:
      "A supplementary bank file holds account numbers (CLAUDE.md rule 9): only a person downloads it, on the screen.",
  },
  {
    name: "payroll.confirm_supplementary_file",
    description:
      "Finance or the owner confirms a supplementary bank file went to the bank; never its maker or the run's preparer.",
    kind: "money",
    audience: "manager",
    ...fromSpec(confirmSupplementSpec),
    changes: "many",
    action: at("payroll/payout-actions", "confirmSupplementAction"),
    preview: previewConfirmPayrollSupplement,
    agent: false,
    agentNote:
      "Confirming a payment went to the bank is a person's statement (rule 10); Lira never confirms or releases payroll.",
  },
  {
    name: "payroll.carried_deductions_summary",
    description:
      "Gives the total of carried deductions still owed and how many workers owe one, across posted runs.",
    kind: "read",
    audience: "manager",
    roles: PAYROLL_READERS,
    input: null,
    changes: "none",
    action: null,
    read: ({ supabase, organisationId }) => loadCarriedDeductionsSummary(supabase, organisationId),
    agent: false,
    agentNote:
      "Carried deductions are amounts owed by named people from their pay; a person reads them on the payroll page (security review L3).",
  },
  // -------------------------------------------------------------------------
  // Payslips: PDFs, the worker app and notices (payroll/payslip-actions.ts, slice 5.5)
  // -------------------------------------------------------------------------
  {
    name: "payroll.payslip_pdf",
    description:
      "Opens one payslip's PDF through a 60-second link for owner, HR or finance, and records the download.",
    kind: "read",
    audience: "manager",
    ...fromSpec(downloadPayslipSpec),
    changes: "none",
    action: at("payroll/payslip-actions", "downloadPayslipAction"),
    agent: false,
    agentNote:
      "A payslip PDF holds a person's pay; it is downloaded by a person on the screen, never by Lira.",
  },
  {
    name: "payroll.publish_payslips",
    description:
      "Makes the payslip PDFs and worker notices a released run is still missing, without repeating any.",
    kind: "write",
    audience: "manager",
    roles: PAYSLIP_PUBLISHERS,
    input: publishPayslipsSpec.schema,
    changes: "many",
    action: at("payroll/payslip-actions", "publishPayslipsAction"),
    preview: previewPublishPayslipsCapability,
    // Role parity Finance (owner, 3 Dec 2026): a card, released runs only; it tells workers as
    // the screen does (in the app and by email), never a client.
    agent: true,
  },
  {
    name: "me.payslip_pdf",
    description: "A worker downloads their own released payslip as a PDF through a 60-second link.",
    kind: "read",
    audience: "worker",
    roles: [],
    input: payslipIdSchema,
    changes: "none",
    action: at("payroll/payslip-actions", "downloadMyPayslipAction"),
    agent: false,
    agentNote: "Worker app only.",
  },
  {
    name: "me.ask_hr_about_payslip",
    description: "A worker asks HR a question about one of their payslips from the worker app.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: askHrSchema,
    changes: "one",
    action: at("payroll/payslip-actions", "askHrAboutPayslipAction"),
    agent: false,
    agentNote: "A question is the worker's own words, written in the worker app.",
  },
  // -------------------------------------------------------------------------
  // Payroll tax records (payroll/tax-records-actions.ts, slice 5.9a)
  // -------------------------------------------------------------------------
  {
    name: "payroll.record_opening_balance",
    description:
      "Records or corrects a worker's opening balance for the tax year: gross, chargeable pay, PAYE and pension to a month.",
    kind: "money",
    audience: "manager",
    ...fromSpec(recordOpeningSpec),
    changes: "one",
    action: at("payroll/tax-records-actions", "recordOpeningBalanceAction"),
    preview: previewRecordOpeningBalance,
    agent: false,
    agentNote: TAX_RECORDS_NOTE,
  },
  {
    name: "payroll.import_opening_balances",
    description:
      "Imports opening balances for many workers at go-live from pasted rows, correcting any already on file.",
    kind: "money",
    audience: "manager",
    ...fromSpec(importOpeningSpec),
    changes: "many",
    action: at("payroll/tax-records-actions", "importOpeningBalancesAction"),
    preview: previewImportOpeningBalances,
    agent: false,
    agentNote: TAX_RECORDS_NOTE,
  },
  {
    name: "payroll.declare_relief",
    description:
      "Declares or corrects a worker's rent, NHIS or life assurance relief for a tax year, counted once verified.",
    kind: "money",
    audience: "manager",
    ...fromSpec(declareReliefSpec),
    changes: "one",
    action: at("payroll/tax-records-actions", "declareReliefAction"),
    preview: previewDeclarePayrollRelief,
    agent: false,
    agentNote: TAX_RECORDS_NOTE,
  },
  {
    name: "payroll.start_relief_proof",
    description: "Prepares the upload of a relief's proof file to the private proof store.",
    kind: "write",
    audience: "manager",
    ...fromSpec(startProofSpec),
    changes: "none",
    action: at("payroll/tax-records-actions", "startReliefProofAction"),
    agent: false,
    agentNote: FILES,
  },
  {
    name: "payroll.record_relief_proof",
    description: "Checks an uploaded proof file by its bytes and records it against the relief.",
    kind: "write",
    audience: "manager",
    ...fromSpec(recordProofSpec),
    changes: "one",
    action: at("payroll/tax-records-actions", "recordReliefProofAction"),
    agent: false,
    agentNote: FILES,
  },
  {
    name: "payroll.verify_relief",
    description:
      "Verifies or rejects a relief's proof, which decides whether PAYE counts the relief.",
    kind: "money",
    audience: "manager",
    ...fromSpec(verifyReliefSpec),
    changes: "one",
    action: at("payroll/tax-records-actions", "verifyReliefAction"),
    preview: previewVerifyPayrollRelief,
    agent: false,
    agentNote: TAX_RECORDS_NOTE,
  },
  {
    name: "payroll.open_relief_proof",
    description: "Gives a 60-second link to a relief's proof file, audited.",
    kind: "write",
    audience: "manager",
    ...fromSpec(proofLinkSpec),
    changes: "none",
    action: at("payroll/tax-records-actions", "reliefProofLinkAction"),
    agent: false,
    agentNote: OPEN_FILE,
  },
  {
    name: "payroll.set_nhf_number",
    description:
      "Records or removes a worker's NHF number (masked to the last 4); NHF is deducted only with one on file.",
    kind: "money",
    audience: "manager",
    ...fromSpec(nhfNumberSpec),
    changes: "one",
    action: at("payroll/tax-records-actions", "setNhfNumberAction"),
    preview: previewSetNhfNumber,
    agent: false,
    agentNote: REVEAL,
  },
  {
    name: "payroll.set_itf_turnover",
    description:
      "Sets whether the company's turnover is N50 million or more, which makes ITF apply whatever the headcount.",
    kind: "money",
    audience: "manager",
    ...fromSpec(itfFlagSpec),
    changes: "one",
    action: at("payroll/tax-records-actions", "setItfTurnoverAction"),
    preview: previewSetItfTurnover,
    agent: false,
    agentNote: TAX_RECORDS_NOTE,
  },
  {
    name: "payroll.set_rotation_clause",
    description:
      "Confirms or withdraws that the contracts or handbook state the rotation day-off deduction.",
    kind: "money",
    audience: "manager",
    ...fromSpec(rotationClauseSpec),
    changes: "one",
    action: at("payroll/tax-records-actions", "setRotationClauseAction"),
    preview: previewSetRotationClause,
    agent: false,
    agentNote:
      "Whether the employment contracts or handbook state the deduction is the owner's or HR's statement, made on the screen with the documents in hand (slice L2.19, employment lawyer 4 Dec 2026).",
  },
  {
    name: "attendance.set",
    description:
      "Sets whether a person, staff category, department or office clocks in, from a date.",
    kind: "write",
    audience: "manager",
    ...fromSpec(attendanceSpec),
    changes: "many",
    action: at("people/attendance-actions", "setAttendanceAction"),
    preview: previewSetAttendance,
    agent: false,
    agentNote:
      "Who clocks in decides who has shifts and hours, so the owner or HR sets it on screen; the database refuses any request carrying a Lira card (slice 12.9).",
  },
  {
    name: "payroll.set_pay_exclusion",
    description:
      "Says a person isn't paid through Metalira from a pay cycle, with a reason, or is paid here again.",
    kind: "money",
    audience: "manager",
    ...fromSpec(payExclusionSpec),
    changes: "one",
    action: at("payroll/tax-records-actions", "setPayExclusionAction"),
    preview: previewSetPayExclusion,
    agent: false,
    agentNote:
      "Who the company pays outside Metalira is the owner's or HR's own statement, made on the person's page; the database refuses it through Lira (slice 12.4).",
  },
  {
    name: "payroll.set_office_pay_rule",
    description:
      "Sets whether working days at one of the company's own premises count by the usual days or the rota.",
    kind: "money",
    audience: "manager",
    ...fromSpec(officePaySpec),
    changes: "one",
    action: at("payroll/office-pay-actions", "setOfficePayRuleAction"),
    preview: previewSetOfficePayRule,
    agent: false,
    agentNote:
      "It changes what joiners, leavers and extra days are paid, so the owner or HR sets it on the place's page; the database refuses it through Lira (slice 12.7).",
  },
  {
    name: "payroll.set_rota_pay_exception",
    description:
      "Counts one person's working days by their usual days for one pay cycle at a place on the rota, or puts it back.",
    kind: "money",
    audience: "manager",
    ...fromSpec(rotaPayExceptionSpec),
    changes: "one",
    action: at("payroll/run-actions", "setRotaPayExceptionAction"),
    preview: previewSetRotaPayException,
    agent: false,
    agentNote:
      "It changes what someone is paid, so the owner or HR sets it on the pay run; the database refuses it through Lira (slice 12.7).",
  },
  {
    name: "payroll.settle_worker_pay",
    description:
      "Records that owed days or a returned pay cycle were settled outside Metalira, or undoes that record.",
    kind: "money",
    audience: "manager",
    ...fromSpec(paySettlementSpec),
    changes: "one",
    action: at("payroll/tax-records-actions", "setPaySettlementAction"),
    preview: previewSettleWorkerPay,
    agent: false,
    agentNote:
      "What the company settled outside Metalira is the owner's or HR's own statement, made on the person's page; the database refuses it through Lira (slice 12.4).",
  },
  {
    name: "payroll.answer_leave_days",
    description:
      "Says which days of an approved leave with no shift were working days, for a draft run, with a reason, or takes that back.",
    kind: "money",
    audience: "manager",
    ...fromSpec(leaveDaysSpec),
    changes: "one",
    action: at("payroll/run-actions", "answerLeaveDaysAction"),
    preview: previewAnswerLeaveDays,
    agent: false,
    agentNote:
      "Which leave days were working days changes someone's pay: whoever prepares payroll says it on the run; the database refuses it through Lira (slice 12.10).",
  },
  {
    name: "payroll.set_annual_working_days",
    description:
      "Sets the company's annual working days from a date, which pay in lieu of untaken leave is worked out on.",
    kind: "money",
    audience: "manager",
    ...fromSpec(annualWorkingDaysSpec),
    changes: "one",
    action: at("payroll/tax-records-actions", "setAnnualWorkingDaysAction"),
    preview: previewSetAnnualWorkingDays,
    agent: false,
    agentNote:
      "A payroll setting that changes leavers' pay: the owner or HR sets it on the screen (slice LW.1, employment lawyer 4 Dec 2026).",
  },
  // -------------------------------------------------------------------------
  // Statutory remittances (payroll/remittance-actions.ts, slice 5.6)
  // -------------------------------------------------------------------------
  {
    name: "payroll.remittances_summary",
    description:
      "Counts statutory remittances paid, due, overdue and past the PAYE penalty date, with the total still owed.",
    kind: "read",
    audience: "manager",
    roles: REMITTANCE_RECORDERS,
    input: null,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }) =>
      loadRemittanceSummary(
        supabase,
        organisationId,
        await organisationToday(supabase, organisationId),
      ),
    agent: true,
  },
  {
    name: "payroll.preview_remittance_payment",
    description:
      "Works out what recording a remittance payment will do, against the amount due, without saving.",
    kind: "read",
    audience: "manager",
    roles: REMITTANCE_RECORDERS,
    input: previewPaymentSchema,
    changes: "none",
    action: at("payroll/remittance-actions", "previewRemittancePaymentAction"),
    agent: false,
    agentNote: REMITTANCE_NOTE,
  },
  {
    name: "payroll.start_remittance_receipt",
    description: "Prepares the upload of a remittance's receipt to the private evidence store.",
    kind: "write",
    audience: "manager",
    ...fromSpec(startReceiptSpec),
    changes: "none",
    action: at("payroll/remittance-actions", "startRemittanceReceiptAction"),
    agent: false,
    agentNote: REMITTANCE_NOTE,
  },
  {
    name: "payroll.record_remittance_payment",
    description:
      "Records, once, that a statutory remittance was paid, with the date, amount, reference and receipt.",
    kind: "money",
    audience: "manager",
    ...fromSpec(recordPaymentSpec),
    changes: "many",
    action: at("payroll/remittance-actions", "recordRemittancePaymentAction"),
    preview: previewRecordRemittancePayment,
    agent: false,
    agentNote: REMITTANCE_NOTE,
  },
  {
    name: "payroll.void_remittance_payment",
    description:
      "Voids a wrong remittance payment record with a reason, so the right one can be recorded.",
    kind: "money",
    audience: "manager",
    ...fromSpec(voidPaymentSpec),
    changes: "one",
    action: at("payroll/remittance-actions", "voidRemittancePaymentAction"),
    preview: previewVoidRemittancePayment,
    agent: false,
    agentNote: REMITTANCE_NOTE,
  },
  {
    name: "payroll.set_remittance_due_days",
    description:
      "Sets the company's own PAYE, NHF, NSITF and ITF due days, used only when earlier than the statutory deadline.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setDueDaysSpec),
    changes: "one",
    action: at("payroll/remittance-actions", "setRemittanceDueDaysAction"),
    agent: false,
    agentNote: NO_PAYROLL,
  },
  {
    name: "payroll.download_schedule",
    description:
      "Gives the page that streams a remittance's schedule (TINs or RSA PINs), never stored, audited on download.",
    kind: "read",
    audience: "manager",
    roles: REMITTANCE_RECORDERS,
    input: remittanceIdSchema,
    changes: "none",
    action: null,
    // Only where the file is: the route (/app/payroll/remittances/[id]/schedule) makes and
    // audits it for a person on the screen.
    read: async (_ctx, input) => ({
      href: `/app/payroll/remittances/${remittanceIdSchema.parse(input).remittanceId}/schedule`,
    }),
    agent: false,
    agentNote:
      "Schedules carry TINs and RSA PINs; Lira never downloads payroll files (docs/PHASE_5.md decision 8).",
  },
  {
    name: "payroll.preview_remittance_refund",
    description:
      "Works out what recording a refund of a payment on a voided remittance will do, without saving.",
    kind: "read",
    audience: "manager",
    roles: REMITTANCE_RECORDERS,
    input: previewRefundSchema,
    changes: "none",
    action: at("payroll/remittance-actions", "previewRemittanceRefundAction"),
    agent: false,
    agentNote: REMITTANCE_NOTE,
  },
  {
    name: "payroll.start_refund_receipt",
    description: "Prepares the upload of a refund's receipt to the private evidence store.",
    kind: "write",
    audience: "manager",
    ...fromSpec(startRefundReceiptSpec),
    changes: "none",
    action: at("payroll/remittance-actions", "startRefundReceiptAction"),
    agent: false,
    agentNote: REMITTANCE_NOTE,
  },
  {
    name: "payroll.record_remittance_refund",
    description:
      "Records a refund an authority sent back for a payment on a remittance a reversal voided, with its receipt.",
    kind: "money",
    audience: "manager",
    ...fromSpec(recordRefundSpec),
    changes: "one",
    action: at("payroll/remittance-actions", "recordRemittanceRefundAction"),
    preview: previewRemittanceRefund,
    agent: false,
    agentNote: REMITTANCE_NOTE,
  },
  {
    name: "payroll.offset_remittance_payment",
    description:
      "Offsets a payment on a voided remittance against a later remittance to the same authority.",
    kind: "money",
    audience: "manager",
    ...fromSpec(recordOffsetSpec),
    changes: "many",
    action: at("payroll/remittance-actions", "offsetRemittancePaymentAction"),
    preview: previewRemittanceOffset,
    agent: false,
    agentNote:
      "Whether an authority accepts an offset is a person's call with the adviser (RULES_NIGERIA open point 8); Lira never records payments or offsets.",
  },
  {
    name: "payroll.open_remittance_receipt",
    description: "Makes a 60-second link that opens a recorded remittance payment's receipt.",
    kind: "read",
    audience: "manager",
    roles: REMITTANCE_RECORDERS,
    input: receiptLinkSchema,
    changes: "none",
    action: at("payroll/remittance-actions", "remittanceReceiptLinkAction"),
    agent: false,
    agentNote: "Opening a payroll file is a person's step on the screen; Lira never opens files.",
  },
  // -------------------------------------------------------------------------
  // Leave requests and balances (people/leave-request-actions.ts, own-leave-actions.ts, 4.4)
  // -------------------------------------------------------------------------
  {
    name: "leave.summary",
    description:
      "Counts leave today, waiting and starting in 14 days, and names who is on leave today and whose requests wait for you.",
    kind: "read",
    audience: "manager",
    roles: LEAVE_READERS,
    input: null,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }) =>
      loadLeaveSummary(supabase, organisationId, await organisationToday(supabase, organisationId)),
    agent: true,
  },
  {
    name: "leave.requests",
    description:
      "Lists leave requests with dates, days and each step's decision; ops managers see dates and type only.",
    kind: "read",
    audience: "manager",
    roles: LEAVE_READERS,
    input: leaveListSchema,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }, input) => {
      const filter = leaveListSchema.parse(input ?? {});
      const statuses =
        filter.status === "waiting"
          ? (["pending_line_manager", "pending_hr"] as const)
          : filter.status === "approved"
            ? (["approved"] as const)
            : null;
      const rows = await loadLeaveRequests(supabase, organisationId, {
        statuses: statuses ? [...statuses] : null,
        from: filter.from ?? null,
        to: filter.to ?? null,
      });
      // No reasons or notes: names, dates, days and status only.
      return rows.map((r) => ({
        id: r.id,
        worker: r.workerName,
        type: r.leaveTypeName,
        startDate: r.startDate,
        endDate: r.endDate,
        days: r.days,
        status: r.status,
        yoursToDecide: r.canDecideStep1 || r.canDecideStep2,
      }));
    },
    agent: true,
  },
  {
    name: "leave.balances",
    description:
      "Shows leave balances for the year by worker and type: granted, taken, waiting and left.",
    kind: "read",
    audience: "manager",
    roles: BALANCE_READERS,
    input: leaveBalancesSchema,
    changes: "none",
    action: null,
    read: async ({ supabase, organisationId }, input) => {
      const { workerId, year } = leaveBalancesSchema.parse(input ?? {});
      const today = await organisationToday(supabase, organisationId);
      return loadBalances(
        supabase,
        organisationId,
        year ?? Number(today.slice(0, 4)),
        workerId ? [workerId] : undefined,
      );
    },
    agent: true,
  },
  {
    name: "leave.decide_line_manager",
    description:
      "Step 1: the worker's line manager approves a leave request (on to HR) or declines it with a note.",
    kind: "write",
    audience: "manager",
    ...fromSpec(decideLineManagerSpec),
    changes: "many",
    action: at("people/leave-request-actions", "decideLeaveLineManagerAction"),
    preview: previewLineManagerLeaveDecision,
    // Role parity HR (owner decision 2, 3 Dec 2026): a decision card, one request; the
    // certificate is never marked seen through Lira.
    agent: true,
  },
  {
    name: "leave.decide_hr",
    description:
      "Step 2: HR approves leave (days off the balance, the worker's shifts in the range opened) or declines it with a note.",
    kind: "write",
    audience: "manager",
    ...fromSpec(decideHrSpec),
    changes: "many",
    action: at("people/leave-request-actions", "decideLeaveHrAction"),
    preview: previewHrLeaveDecision,
    // Role parity HR (owner decision 2, 3 Dec 2026): a decision card, one request a card; a
    // certificate is never marked seen through Lira (owner's delegation).
    agent: true,
  },
  // Bulk approve (people/leave-bulk-actions.ts, slice U.2)
  {
    name: "leave.bulk_approve",
    description:
      "Approves up to 500 selected leave requests at the caller's step; any that fail a check are skipped and listed.",
    kind: "write",
    audience: "manager",
    ...fromSpec(bulkApproveLeaveSpec),
    changes: "many",
    action: at("people/leave-bulk-actions", "bulkApproveLeaveAction"),
    preview: previewBulkLeave,
    agent: false,
    agentNote: BULK_LIST,
  },
  {
    name: "leave.preview_bulk_approve",
    description:
      "Lists which selected leave requests a bulk approve would approve, and which it skips and why.",
    kind: "read",
    audience: "manager",
    ...fromSpec(previewBulkLeaveSpec),
    changes: "none",
    action: at("people/leave-bulk-actions", "previewBulkLeaveAction"),
    agent: false,
    agentNote: BULK_LIST,
  },
  {
    name: "leave.cancel",
    description:
      "HR cancels a leave request with a reason; cancelling approved leave gives the days back.",
    kind: "write",
    audience: "manager",
    ...fromSpec(cancelLeaveSpec),
    changes: "many",
    action: at("people/leave-request-actions", "cancelLeaveAction"),
    preview: previewCancelLeave,
    // Role parity HR (owner, 3 Dec 2026; docs/LIRA.md "What role parity HR built"): a card.
    agent: true,
  },
  {
    name: "leave.adjust_balance",
    description:
      "HR adds or takes away leave days for one worker, type and year, with a reason kept in the ledger.",
    kind: "write",
    audience: "manager",
    ...fromSpec(adjustLeaveSpec),
    changes: "one",
    action: at("people/leave-request-actions", "adjustLeaveBalanceAction"),
    preview: previewAdjustBalance,
    // Role parity HR (owner, 3 Dec 2026; docs/LIRA.md "What role parity HR built"): a card.
    agent: true,
  },
  {
    name: "me.request_leave",
    description:
      "A worker asks for leave of one type between two dates; the working days are counted for them.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: requestLeaveSchema,
    changes: "one",
    action: at("people/own-leave-actions", "requestLeaveAction"),
    preview: previewMyLeaveRequest,
    // Slice 9.7: worker Lira's card for the worker's own request; the worker presses Confirm and
    // the line manager, then HR, decide.
    agent: true,
  },
  {
    name: "me.cancel_leave",
    description: "A worker cancels their own leave request before the final decision.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: cancelOwnLeaveSchema,
    changes: "one",
    action: at("people/own-leave-actions", "cancelOwnLeaveAction"),
    agent: false,
    agentNote: "Cancelling is the worker's own choice, made in the worker app.",
  },
  // Slice 9.2: closing the account and data requests. Never through Lira (the database refuses
  // them on the Lira channel too, MLDX0). The exports themselves are route handlers, not actions.
  {
    name: "company.close_account",
    description:
      "An owner closes the company's account after typing their password; its data is due for deletion 12 months later.",
    kind: "write",
    audience: "manager",
    ...fromSpec(closeCompanySpec),
    changes: "one",
    action: at("data-export/closure-actions", "closeCompanyAction"),
    agent: false,
    agentNote:
      "Closing the account needs the owner's password typed in the last 5 minutes and starts the countdown to deleting the company's data (slice 9.2).",
  },
  {
    name: "company.reopen_account",
    description:
      "An owner reopens a closed account before its deletion date, after typing their password.",
    kind: "write",
    audience: "manager",
    ...fromSpec(reopenCompanySpec),
    changes: "one",
    action: at("data-export/closure-actions", "reopenCompanyAction"),
    agent: false,
    agentNote: "Needs the owner's password typed in the last 5 minutes (slice 9.2).",
  },
  {
    name: "company.accept_dpa",
    description:
      "An owner accepts the Data Processing Agreement for the company; the version, the owner and the time are recorded.",
    kind: "write",
    audience: "manager",
    ...fromSpec(acceptDpaSpec),
    changes: "one",
    action: at("legal/dpa-actions", "acceptDpaAction"),
    agent: false,
    agentNote:
      "A legal agreement the company's owner accepts on the screen, only once the lawyer has approved it (slice 9.3).",
  },
  {
    name: "me.request_data_copy",
    description: "A worker asks HR for a copy of the personal data the company holds about them.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: null,
    changes: "one",
    action: at("data-export/request-actions", "requestMyDataCopyAction"),
    agent: false,
    agentNote: "A data request is the worker's own, made in the worker app (slice 9.2).",
  },
  // -------------------------------------------------------------------------
  // Team chat (slice 14.0): managers and workers alike; never Lira (MLCH0 in the database). The
  // screens call route handlers (src/server/chat/http.ts), not Server Actions, so only the switch is
  // listed.
  // -------------------------------------------------------------------------
  {
    name: "company.set_chat",
    description: "Turns team chat on for managers or for everyone, or off (an owner).",
    kind: "write",
    audience: "manager",
    ...fromSpec(setCompanyChatSpec),
    changes: "one",
    action: at("chat/settings-actions", "setCompanyChatAction"),
    agent: false,
    agentNote: CHAT,
  },
  // Slice ML.1: the morning brief's switches. Someone on the phone app stops their own there, and
  // opening or dismissing one is a mark, not a change to list.
  {
    name: "company.set_brief",
    description: "Turns the morning brief on for managers or everyone, or off, and sets its time.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setCompanyBriefSpec),
    changes: "one",
    action: at("brief/actions", "setCompanyBriefAction"),
    agent: false,
    agentNote: BRIEF,
  },
  {
    name: "account.set_brief",
    description: "Stops or starts the signed-in manager's own morning brief.",
    kind: "write",
    audience: "manager",
    ...fromSpec(setMyBriefSpec),
    changes: "one",
    action: at("brief/actions", "setMyBriefAction"),
    agent: false,
    agentNote: BRIEF,
  },
  {
    name: "me.set_brief",
    description: "Stops or starts a worker's own morning brief.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: setMyBriefSchema,
    changes: "one",
    action: at("brief/actions", "setWorkerBriefAction"),
    agent: false,
    agentNote: BRIEF,
  },
  {
    name: "me.mark_brief_seen",
    description: "Notes that the signed-in person opened or dismissed today's morning brief.",
    kind: "write",
    audience: "worker",
    roles: [],
    input: null,
    changes: "one",
    action: at("brief/actions", "markBriefSeenAction"),
    agent: false,
    agentNote: BRIEF,
  },
  {
    name: "company.set_chat_groups",
    description: "Turns the team chat groups the app makes on or off, kind by kind (an owner).",
    kind: "write",
    audience: "manager",
    ...fromSpec(setCompanyChatGroupsSpec),
    changes: "one",
    action: at("chat/settings-actions", "setCompanyChatGroupsAction"),
    agent: false,
    agentNote: CHAT,
  },
  {
    name: "company.set_alert_hours",
    description: "Sets the working hours for phone alerts to people with no rota (an owner).",
    kind: "write",
    audience: "manager",
    ...fromSpec(setAlertHoursSpec),
    changes: "one",
    action: at("chat/settings-actions", "setAlertHoursAction"),
    agent: false,
    agentNote: "Phone alerts are set on screen, never by Lira (docs/PHASE_14.md, slice 14.5).",
  },
  // Slice 9.4: Metalira's own subscription. Never through Lira (the database refuses the Lira
  // channel too, MLSU5): Lira never pays or changes the plan.
  {
    name: "subscription.choose_plan",
    description: "An owner chooses the Metalira plan and billing that apply from the next invoice.",
    kind: "write",
    audience: "manager",
    ...fromSpec(choosePlanSpec),
    changes: "one",
    action: at("billing/subscription-actions", "choosePlanAction"),
    agent: false,
    agentNote:
      "The plan is Metalira's price for the company: the owner chooses it on screen (slice 9.4).",
  },
  {
    name: "subscription.extend_trial",
    description:
      "An owner extends the company's trial once, by 15 days, while it is still running.",
    kind: "write",
    audience: "manager",
    ...fromSpec(extendTrialSpec),
    changes: "one",
    action: at("billing/subscription-actions", "extendTrialAction"),
    agent: false,
    agentNote: "The subscription is changed on screen by an owner (slice 9.4).",
  },
  {
    name: "subscription.start_now",
    description: "An owner who has chosen a plan ends the trial early so the paid plan starts now.",
    kind: "write",
    audience: "manager",
    ...fromSpec(startPlanNowSpec),
    changes: "one",
    action: at("billing/subscription-actions", "startPlanNowAction"),
    agent: false,
    agentNote: "Starting the paid plan is the owner's own decision, made on screen (slice 9.4).",
  },
  {
    name: "subscription.cancel_plan",
    description:
      "An owner cancels the Metalira plan: it stops at the end of the paid period, nothing is deleted.",
    kind: "write",
    audience: "manager",
    ...fromSpec(cancelPlanSpec),
    changes: "one",
    action: at("billing/subscription-actions", "cancelPlanAction"),
    agent: false,
    agentNote:
      "Cancelling the subscription is the owner's own decision, made on screen (slice 11.16).",
  },
  {
    name: "subscription.undo_cancel",
    description: "An owner takes back a cancel before it takes effect, so the plan carries on.",
    kind: "write",
    audience: "manager",
    ...fromSpec(undoCancelSpec),
    changes: "one",
    action: at("billing/subscription-actions", "undoCancelAction"),
    agent: false,
    agentNote: "Cancelling and undoing it is the owner's own decision, on screen (slice 11.16).",
  },
  {
    name: "subscription.buy_lira_pack",
    description: "An owner asks for an invoice for 1,000 more Lira questions this month.",
    kind: "money",
    audience: "manager",
    ...fromSpec(buyLiraPackSpec),
    changes: "one",
    action: at("billing/subscription-actions", "buyLiraPackAction"),
    agent: false,
    agentNote: "Buying from Metalira is the owner's own decision, made on screen (slice 9.4).",
  },
  {
    name: "subscription.pay_invoice",
    description: "An owner, super admin or Finance opens the payment page for a Metalira invoice.",
    kind: "money",
    audience: "manager",
    ...fromSpec(payInvoiceSpec),
    changes: "one",
    action: at("billing/subscription-actions", "payInvoiceAction"),
    agent: false,
    agentNote: "Lira never pays or moves money (slice 9.4).",
  },
  // -------------------------------------------------------------------------
  // Slice AP.1: Metalira's own admin portal (admin/actions.ts). Platform staff, not a company
  // role (the database checks the admin role and the aal2 session); never Lira.
  // -------------------------------------------------------------------------
  {
    name: "admin.sign_in",
    description: "Signs a Metalira admin in with email and password, before the code step.",
    kind: "write",
    audience: "public",
    roles: [],
    input: adminSignInSchema,
    changes: "none",
    action: at("admin/actions", "adminSignInAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.join_sign_in",
    description: "Signs an invited admin in with the password of the invited address.",
    kind: "write",
    audience: "public",
    roles: [],
    input: adminJoinSignInSchema,
    changes: "none",
    action: at("admin/actions", "joinSignInAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.join_create_login",
    description: "Makes the login for an invited admin address that has none.",
    kind: "write",
    audience: "public",
    roles: [],
    input: adminJoinCreateSchema,
    changes: "one",
    action: at("admin/actions", "joinCreateLoginAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.start_totp",
    description: "Starts setting up an authenticator app for the admin portal.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "one",
    action: at("admin/actions", "startTotpEnrolAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.verify_totp_enrol",
    description: "Turns on an authenticator app with its first code and opens the portal.",
    kind: "write",
    audience: "public",
    roles: [],
    input: adminTotpEnrolSchema,
    changes: "one",
    action: at("admin/actions", "verifyTotpEnrolAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.verify_totp",
    description: "Checks an admin's authenticator code and opens the portal.",
    kind: "write",
    audience: "public",
    roles: [],
    input: adminTotpCodeSchema,
    changes: "none",
    action: at("admin/actions", "verifyTotpAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.sign_out",
    description: "Signs an admin out of the portal in this browser.",
    kind: "write",
    audience: "public",
    roles: [],
    input: null,
    changes: "none",
    action: at("admin/actions", "adminSignOutAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.add",
    description: "Invites an admin by email, at once or after a second admin confirms.",
    kind: "write",
    audience: "public",
    roles: [],
    input: adminAddSchema,
    changes: "one",
    action: at("admin/actions", "addAdminAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.change_role",
    description: "Changes an admin's role, at once or after a second admin confirms.",
    kind: "write",
    audience: "public",
    roles: [],
    input: adminChangeRoleSchema,
    changes: "one",
    action: at("admin/actions", "changeAdminRoleAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.remove",
    description: "Removes an admin, at once or after a second admin confirms.",
    kind: "write",
    audience: "public",
    roles: [],
    input: adminRemoveSchema,
    changes: "one",
    action: at("admin/actions", "removeAdminAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.confirm_request",
    description: "Confirms another admin's change to the admin team, as the second admin.",
    kind: "write",
    audience: "public",
    roles: [],
    input: adminRequestSchema,
    changes: "one",
    action: at("admin/actions", "confirmAdminRequestAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.cancel_request",
    description: "Withdraws or declines a change to the admin team that is waiting.",
    kind: "write",
    audience: "public",
    roles: [],
    input: adminRequestSchema,
    changes: "one",
    action: at("admin/actions", "cancelAdminRequestAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.resend_invite",
    description: "Sends a new admin invite link and stops the old one.",
    kind: "write",
    audience: "public",
    roles: [],
    input: adminInviteIdSchema,
    changes: "one",
    action: at("admin/actions", "resendAdminInviteAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.cancel_invite",
    description: "Cancels an admin invite so its link stops working.",
    kind: "write",
    audience: "public",
    roles: [],
    input: adminInviteIdSchema,
    changes: "one",
    action: at("admin/actions", "cancelAdminInviteAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  }, // -------------------------------------------------------------------------
  // Slice AP.3: the admin portal's actions on a company (admin/company-actions.ts). Platform
  // staff; the database checks the admin role, the aal2 session and MLPAC; never Lira.
  // -------------------------------------------------------------------------
  {
    name: "admin.provision_company",
    description: "Sets up a new customer company and emails its owner an invite (owner admins).",
    kind: "write",
    audience: "public",
    roles: [],
    input: provisionSchema,
    changes: "many",
    action: at("admin/company-actions", "provisionCompanyAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.resend_owner_invite",
    description: "Sends a provisioned company's owner invite again and stops the old link.",
    kind: "write",
    audience: "public",
    roles: [],
    input: companyIdSchema,
    changes: "one",
    action: at("admin/company-actions", "resendOwnerInviteAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.extend_trial",
    description: "Gives a company free trial days before its first paid period.",
    kind: "money",
    audience: "public",
    roles: [],
    input: adminExtendTrialSchema,
    changes: "one",
    action: at("admin/company-actions", "extendTrialAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.set_plan",
    description: "Sets the plan a company's next subscription invoice uses.",
    kind: "money",
    audience: "public",
    roles: [],
    input: setPlanSchema,
    changes: "one",
    action: at("admin/company-actions", "setPlanAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.set_discount",
    description: "Sets Metalira's discount on a company's subscription invoices.",
    kind: "money",
    audience: "public",
    roles: [],
    input: setDiscountSchema,
    changes: "one",
    action: at("admin/company-actions", "setDiscountAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.credit_invoice",
    description: "Issues a credit note for one whole subscription invoice.",
    kind: "money",
    audience: "public",
    roles: [],
    input: creditInvoiceSchema,
    changes: "one",
    action: at("admin/company-actions", "creditInvoiceAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.review_payment",
    description: "Marks a subscription payment waiting for review as reviewed; no money moves.",
    kind: "write",
    audience: "public",
    roles: [],
    input: reviewPaymentSchema,
    changes: "one",
    action: at("admin/company-actions", "reviewPaymentAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.set_module",
    description: "Adds a module to a company (on at once) or removes it (off and locked).",
    kind: "write",
    audience: "public",
    roles: [],
    input: setModuleSchema,
    changes: "one",
    action: at("admin/company-actions", "setModuleAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.suspend_company",
    description: "Suspends a company: read-only, sign-in still works.",
    kind: "write",
    audience: "public",
    roles: [],
    input: companyReasonSchema,
    changes: "one",
    action: at("admin/company-actions", "suspendCompanyAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.ban_company",
    description:
      "Bans a company (nobody in it signs in), through a second admin once there are two.",
    kind: "write",
    audience: "public",
    roles: [],
    input: companyReasonSchema,
    changes: "many",
    action: at("admin/company-actions", "banCompanyAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.confirm_ban",
    description: "A second admin confirms a ban that is waiting.",
    kind: "write",
    audience: "public",
    roles: [],
    input: adminRequestSchema,
    changes: "many",
    action: at("admin/company-actions", "confirmBanAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.lift_hold",
    description: "Lifts a company's suspension or ban.",
    kind: "write",
    audience: "public",
    roles: [],
    input: companyReasonSchema,
    changes: "one",
    action: at("admin/company-actions", "liftHoldAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.add_label",
    description: "Adds a label to a company (pilot, test, VIP, at risk or custom).",
    kind: "write",
    audience: "public",
    roles: [],
    input: addLabelSchema,
    changes: "one",
    action: at("admin/company-actions", "addLabelAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.remove_label",
    description: "Removes a label from a company.",
    kind: "write",
    audience: "public",
    roles: [],
    input: removeLabelSchema,
    changes: "one",
    action: at("admin/company-actions", "removeLabelAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.add_note",
    description: "Adds an admin-only note about a company.",
    kind: "write",
    audience: "public",
    roles: [],
    input: addNoteSchema,
    changes: "one",
    action: at("admin/company-actions", "addNoteAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  }, // -------------------------------------------------------------------------
  // Slice AP.4: the admin portal's platform tools (admin/platform-actions.ts). Platform staff;
  // the database checks the admin role, the aal2 session and MLPAC; never Lira.
  // -------------------------------------------------------------------------
  {
    name: "admin.post_announcement",
    description: "Posts a plain-text banner for managers in every company or chosen companies.",
    kind: "write",
    audience: "public",
    roles: [],
    input: announcementSchema,
    changes: "one",
    action: at("admin/platform-actions", "postAnnouncementAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.withdraw_announcement",
    description: "Withdraws a live or scheduled announcement.",
    kind: "write",
    audience: "public",
    roles: [],
    input: announcementIdSchema,
    changes: "one",
    action: at("admin/platform-actions", "withdrawAnnouncementAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.set_feature",
    description: "Pauses or resumes one feature for a company or for every company.",
    kind: "write",
    audience: "public",
    roles: [],
    input: featureSchema,
    changes: "one",
    action: at("admin/platform-actions", "setFeatureAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.set_maintenance",
    description: "Turns the maintenance page for the customer app on or off.",
    kind: "write",
    audience: "public",
    roles: [],
    input: maintenanceSchema,
    changes: "one",
    action: at("admin/platform-actions", "setMaintenanceAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  }, // -------------------------------------------------------------------------
  // Slice AP.5: the admin portal's support desk (admin/support-actions.ts). Owner and support
  // admins; the database checks the admin role, the aal2 session and MLPAC; never Lira.
  // -------------------------------------------------------------------------
  {
    name: "admin.support_find",
    description:
      "Finds one person in a chosen company by exact email or staff ID (support desk; logged).",
    kind: "write",
    audience: "public",
    roles: [],
    input: supportFindSchema,
    changes: "one",
    action: at("admin/support-actions", "findPersonAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.support_resend_invite",
    description: "Sends a pending manager invite again with a new link (support desk).",
    kind: "write",
    audience: "public",
    roles: [],
    input: supportInviteSchema,
    changes: "one",
    action: at("admin/support-actions", "resendManagerInviteAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.support_resend_worker_invite",
    description: "Sends a worker app invite again with a new link (support desk).",
    kind: "write",
    audience: "public",
    roles: [],
    input: supportWorkerSchema,
    changes: "one",
    action: at("admin/support-actions", "resendWorkerInviteAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.support_password_link",
    description: "Emails a person's own address a link to choose a new password (support desk).",
    kind: "write",
    audience: "public",
    roles: [],
    input: supportLoginSchema,
    changes: "one",
    action: at("admin/support-actions", "sendPasswordLinkAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.support_unlock_sign_in",
    description: "Lifts a manager login's password sign-in lock (support desk).",
    kind: "write",
    audience: "public",
    roles: [],
    input: supportLoginSchema,
    changes: "one",
    action: at("admin/support-actions", "unlockSignInAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.support_unlock_pin",
    description: "Lifts a worker's PIN sign-in lock (support desk).",
    kind: "write",
    audience: "public",
    roles: [],
    input: supportWorkerSchema,
    changes: "one",
    action: at("admin/support-actions", "unlockPinAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.support_sign_out",
    description: "Signs one login out on every device (support desk).",
    kind: "write",
    audience: "public",
    roles: [],
    input: supportLoginSchema,
    changes: "one",
    action: at("admin/support-actions", "signOutEverywhereAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
  {
    name: "admin.support_two_step_reset",
    description: "Starts a manager's two-step reset, confirmed by email, 3 days (support desk).",
    kind: "write",
    audience: "public",
    roles: [],
    input: supportLoginSchema,
    changes: "one",
    action: at("admin/support-actions", "startTwoStepResetAction"),
    agent: false,
    agentNote: ADMIN_PORTAL,
  },
];

/** The capability with this name, or undefined. */
export function findCapability(name: string): Capability | undefined {
  return CAPABILITIES.find((c) => c.name === name);
}
