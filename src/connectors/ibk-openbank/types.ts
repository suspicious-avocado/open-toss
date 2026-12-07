export interface IbkPersonalOpenbankCollectParams {
  from?: string;
  to?: string;
  dryRun?: boolean | string;
  confirmLockoutRisk?: boolean | string;
  headless?: boolean | string;
  slowMoMs?: number | string;
  chromePath?: string;
}

export interface IbkPersonalOpenbankSecrets {
  OPEN_TOSS_IBK_SIGN_CERT_DER?: string;
  OPEN_TOSS_IBK_SIGN_PRI_KEY?: string;
  OPEN_TOSS_IBK_CERT_PASSWORD?: string;
}

export type IbkPersonalOpenbankAccountSource = "IBK" | "OPEN_BANKING";

export type IbkPersonalOpenbankAccountType =
  | "DEMAND_DEPOSIT"
  | "SAVINGS"
  | "TIME_DEPOSIT"
  | "LOAN"
  | "CREDIT_LINE"
  | "OTHER";

export interface IbkPersonalOpenbankTransaction {
  transactionAt: string | null;
  occurredOn: string;
  timeText: string | null;
  direction: "DEPOSIT" | "WITHDRAWAL";
  depositAmount: number;
  withdrawalAmount: number;
  balanceAfterTransaction: number | null;
  description: string;
  counterpartyMasked: string | null;
  branchName: string | null;
  sourceHash: string;
}

export interface IbkPersonalOpenbankAccount {
  source: IbkPersonalOpenbankAccountSource;
  institution: string;
  productName: string;
  accountName: string | null;
  accountNoMasked: string;
  identifierLast4: string;
  accountType: IbkPersonalOpenbankAccountType;
  balance: number | null;
  currency: "KRW";
  transactions: IbkPersonalOpenbankTransaction[];
}

export interface IbkPersonalOpenbankCollection {
  connectorId: "bank-ibk-personal-openbank";
  schemaVersion: 1;
  collectedAt: string;
  range: { start: string; end: string };
  accounts: IbkPersonalOpenbankAccount[];
}

export interface IbkPersonalOpenbankInspection {
  loginPage: boolean;
  certificateLoginFunction: boolean;
  delfinoLoginFunction: boolean;
  nonceEndpoint: boolean;
}

export interface IbkPersonalOpenbankCollectResult {
  dryRun: boolean;
  range: { start: string; end: string };
  inspection?: IbkPersonalOpenbankInspection;
  collection?: IbkPersonalOpenbankCollection;
}

export interface IbkTransactionTableRow {
  dateText: string;
  timeText: string;
  depositText: string;
  withdrawalText: string;
  balanceText: string;
  descriptionText: string;
  counterpartyText: string;
  branchText: string;
}
