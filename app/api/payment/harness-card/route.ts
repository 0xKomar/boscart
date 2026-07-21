import { mkdir, readFile, rename, writeFile, chmod } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { getAccount } from "@/lib/account-store";

export const runtime = "nodejs";

const HARNESS_DIR = path.join(process.cwd(), "agent-harness");
const VAULT_PATH = path.join(HARNESS_DIR, "vault.json");

type HarnessCard = {
  card_number: string;
  exp_month: string;
  exp_year: string;
  cvc: string;
  name_on_card: string;
};

type HarnessVault = {
  profile?: Record<string, unknown>;
  logins?: Record<string, unknown>;
  sandbox_card?: HarnessCard;
  [key: string]: unknown;
};

function digits(value: unknown) {
  return String(value ?? "").replace(/\D/g, "");
}

function validCardNumber(number: string) {
  if (number.length < 12 || number.length > 19) return false;
  let sum = 0;
  let double = false;
  for (let index = number.length - 1; index >= 0; index -= 1) {
    let value = Number(number[index]);
    if (double) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
    double = !double;
  }
  return sum % 10 === 0;
}

function cleanCard(value: Record<string, unknown>): HarnessCard {
  const cardNumber = digits(value.cardNumber);
  const expMonth = digits(value.expMonth).padStart(2, "0");
  let expYear = digits(value.expYear);
  const cvc = digits(value.cvc);
  const nameOnCard = String(value.nameOnCard ?? "").trim();
  if (expYear.length === 2) expYear = `20${expYear}`;
  if (!validCardNumber(cardNumber)) throw new Error("Enter a valid card number");
  if (!/^(0[1-9]|1[0-2])$/.test(expMonth)) throw new Error("Enter a valid expiry month");
  if (!/^20\d{2}$/.test(expYear)) throw new Error("Enter a four-digit expiry year");
  if (!/^\d{3,4}$/.test(cvc)) throw new Error("Enter a valid CVC");
  if (!nameOnCard) throw new Error("Enter the name shown on the card");
  const expiry = new Date(Number(expYear), Number(expMonth), 0, 23, 59, 59);
  if (expiry.getTime() < Date.now()) throw new Error("This card is expired");
  return {
    card_number: cardNumber,
    exp_month: expMonth,
    exp_year: expYear,
    cvc,
    name_on_card: nameOnCard,
  };
}

async function readVault(): Promise<HarnessVault> {
  try {
    return JSON.parse(await readFile(VAULT_PATH, "utf8")) as HarnessVault;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

function summary(card?: HarnessCard) {
  return card
    ? { connected: true, last4: card.card_number.slice(-4), expMonth: card.exp_month, expYear: card.exp_year, nameOnCard: card.name_on_card }
    : { connected: false };
}

export async function GET() {
  const account = await getAccount();
  if (!account) return NextResponse.json({ error: "Sign in first", code: "auth_required" }, { status: 401 });
  try {
    return NextResponse.json({ card: summary((await readVault()).sandbox_card) });
  } catch {
    return NextResponse.json({ card: { connected: false } });
  }
}

export async function POST(request: Request) {
  const account = await getAccount();
  if (!account) return NextResponse.json({ error: "Sign in first", code: "auth_required" }, { status: 401 });
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const card = cleanCard(body);
    const vault = await readVault();
    const next = { ...vault, sandbox_card: card };
    const temporary = `${VAULT_PATH}.tmp-${process.pid}`;
    await mkdir(HARNESS_DIR, { recursive: true });
    await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, VAULT_PATH);
    await chmod(VAULT_PATH, 0o600);
    return NextResponse.json({ card: summary(card) });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not save harness card" },
      { status: 400 },
    );
  }
}
