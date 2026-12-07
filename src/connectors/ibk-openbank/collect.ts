import { loadIbkPersonalOpenbankConfig } from "./config.ts";
import { IbkPersonalOpenbankClient } from "./ibk-personal-openbank-client.ts";
import type {
  IbkPersonalOpenbankCollectParams,
  IbkPersonalOpenbankCollectResult,
  IbkPersonalOpenbankSecrets
} from "./types.ts";

export async function collectIbkPersonalOpenbank(
  params: IbkPersonalOpenbankCollectParams,
  secrets: IbkPersonalOpenbankSecrets
): Promise<IbkPersonalOpenbankCollectResult> {
  const config = loadIbkPersonalOpenbankConfig(params, secrets);
  const client = new IbkPersonalOpenbankClient(config);
  await client.open();
  try {
    if (config.dryRun) {
      return {
        dryRun: true,
        range: { start: config.startDate, end: config.endDate },
        inspection: await client.inspectLoginPage()
      };
    }
    const accounts = await client.collectAccounts();
    return {
      dryRun: false,
      range: { start: config.startDate, end: config.endDate },
      collection: {
        connectorId: "bank-ibk-personal-openbank",
        schemaVersion: 1,
        collectedAt: new Date().toISOString(),
        range: { start: config.startDate, end: config.endDate },
        accounts
      }
    };
  } finally {
    await client.close();
  }
}
