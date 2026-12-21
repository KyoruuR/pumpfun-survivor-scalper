// Selective survivor-scalper for the pumpfun-replay harness (paper only).
//
// Most fresh pump.fun curves are dead within a minute, and the first pump is
// usually the creator's own buy. This bot waits for proof of life instead:
// a coin old enough to have survived its launch, still drawing a crowd of
// distinct buyers with real net inflow over a short tape window, whose
// price rose over that window but has pulled back from the window high --
// buyers stepping into a retrace, not a vertical chase and not a dead dip.
// One fixed-size buy per coin, never pyramided, never re-entered.
//
// Exits are mechanical and valued net of curve fees: stop-loss, take-profit,
// a trailing stop once well in profit, a maximum hold, a creator sell, or
// one very large sell. A single small probe trade at a time backstops the
// distinct-coin guardrail when selective entries run too slowly for a
// 6-hour window; probes pick the most liquid live curve and exit quickly.
//
// Deterministic: decisions depend only on batch events, slots and account
// state. No clock, no randomness, no I/O.

import type { Batch, Bot, BotState, OrderInput } from './vendor/makefun-bot.ts';

export interface Params {
  /** Tape window (slots) for every entry statistic. */
  windowSlots: number;
  /** Minimum buy trades inside the window. */
  minBuys: number;
  /** Minimum distinct buying wallets inside the window. */
  minBuyers: number;
  /** Minimum net inflow (lamports, buys minus sells) inside the window. */
  minNetLamports: number;
  /** Price change over the window must be at least this fraction. */
  minPriceUp: number;
  /** Price change over the window must be at most this fraction. */
  maxPriceUp: number;
  /** Price must be at least this fraction of the window high. */
  dipMinRatio: number;
  /** Price must be at most this fraction of the window high. */
  dipMaxRatio: number;
  /** Largest single wallet's share of window buy volume, 0..1. */
  maxBuyerShare: number;
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAgeSlots: number;
  /** Oldest age at which a coin may be bought. */
  maxAgeSlots: number;
  /** Real SOL reserve band (lamports) at decision time. */
  minReserveLamports: number;
  maxReserveLamports: number;
  /** Lamports spent on one selective buy. */
  stakeLamports: number;
  /** Buy slippage cap, bps. */
  buySlippageBps: number;
  /** Exit when net mark value falls to this fraction of cost. */
  stopLossRatio: number;
  /** Exit when net mark value reaches this multiple of cost. */
  takeProfitRatio: number;
  /** Trailing stop arms at this multiple of cost... */
  trailArmRatio: number;
  /** ...and exits at this fraction of the peak net mark. */
  trailRatio: number;
  /** Exit a position held longer than this many slots. */
  maxHoldSlots: number;
  /** A single sell of at least this many lamports exits the position. */
  bigSellLamports: number;
  /** Exit immediately when the creator sells any amount. */
  exitOnCreatorSell: boolean;
  /** Distinct coins the probe paces toward (guardrail is 20). */
  probeTargetCoins: number;
  /** Slots in the scoring window the pace is planned over (6h). */
  probePaceSlots: number;
  /** Lamports spent on one probe buy. */
  probeLamports: number;
  /** Probe exits: take this gain, cut this loss, or after this many slots. */
  probeTakeRatio: number;
  probeStopRatio: number;
  probeMaxHoldSlots: number;
}

export const DEFAULT_PARAMS: Params = {
  windowSlots: 40,
  minBuys: 8,
  minBuyers: 8,
  minNetLamports: 500_000_000,
  minPriceUp: 0.1,
  maxPriceUp: 0.35,
  dipMinRatio: 0.6,
  dipMaxRatio: 0.8,
  maxBuyerShare: 0.7,
  minAgeSlots: 110,
  maxAgeSlots: 900,
  minReserveLamports: 5_000_000_000,
  maxReserveLamports: 15_000_000_000,
  stakeLamports: 150_000_000, // size cap binds: 1% of a 5-15 SOL reserve
  buySlippageBps: 1500,
  stopLossRatio: 0.95,
  takeProfitRatio: 1.6,
  trailArmRatio: 1.15,
  trailRatio: 0.7,
  maxHoldSlots: 400,
  bigSellLamports: 1_000_000_000,
  exitOnCreatorSell: true,
  probeTargetCoins: 24,
  probePaceSlots: 54_000,
  probeLamports: 12_000_000, // just above the 0.01 round-trip floor
  probeTakeRatio: 1.02,
  probeStopRatio: 0.92,
  probeMaxHoldSlots: 30,
};

/** Curve fees on a sale: protocol 95 bps + creator 30 bps. */
const SELL_FEE_BPS = 125n;
const BPS = 10_000n;
const MIN_BUY_LAMPORTS = 10_000_000n; // guardrail round-trip floor

interface TapeTrade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
}

interface Coin {
  creator: string | null;
  createdSlot: number | null;
  trades: TapeTrade[];
  prices: { slot: number; price: number }[];
  done: boolean;
}

interface Held {
  openedSlot: number;
  peakValue: bigint;
}

export function createStrategy(params: Params): Bot {
  const coins = new Map<string, Coin>();
  const held = new Map<string, Held>();
  const pendingBuys = new Set<string>();
  const pendingSells = new Set<string>();
  const coinsTraded = new Set<string>();
  const probedCoins = new Set<string>();
  const enteredCoins = new Set<string>();
  let probeMint: string | null = null;
  let firstSlot: number | null = null;

  function coinFor(mint: string): Coin {
    let c = coins.get(mint);
    if (c === undefined) {
      c = { creator: null, createdSlot: null, trades: [], prices: [], done: false };
      coins.set(mint, c);
    }
    return c;
  }

  /** Net lamports selling `tokens` would pay at these reserves, fees out. */
  function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
    if (tokens <= 0n || vt <= 0n) return 0n;
    const gross = (tokens * vq) / (vt + tokens);
    return gross - (gross * SELL_FEE_BPS + BPS - 1n) / BPS;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      if (firstSlot === null) firstSlot = slot;
      const orders: OrderInput[] = [];
      const txFee = state.txFeeLamports();

      // ---- fills into the books
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          pendingSells.delete(f.mint);
          if (probeMint === f.mint) probeMint = null;
          const c = coins.get(f.mint);
          if (c !== undefined) c.done = true;
        } else if (f.status === 'filled' && f.side === 'buy') {
          coinsTraded.add(f.mint);
          pendingBuys.delete(f.mint);
          if (probeMint === f.mint) probedCoins.add(f.mint);
          if (!held.has(f.mint)) held.set(f.mint, { openedSlot: slot, peakValue: 0n });
        } else if (f.status === 'filled' && f.side === 'sell') {
          held.delete(f.mint);
          pendingSells.delete(f.mint);
          if (probeMint === f.mint) probeMint = null;
        } else if (f.status !== 'filled') {
          if (f.side === 'buy') pendingBuys.delete(f.mint);
          if (f.side === 'sell') pendingSells.delete(f.mint);
          if (probeMint === f.mint && f.side === 'buy') probeMint = null;
        }
      }

      // ---- events into the tapes
      const creatorSold = new Set<string>();
      const bigSell = new Set<string>();
      const tradedMints = new Set<string>();
      for (const e of batch.events) {
        const c = coinFor(e.mint);
        if (e.event === 'CreateEvent') {
          c.creator = e.creator;
          c.createdSlot = e.slot;
          const vt = Number(e.virtual_token_reserves);
          if (vt > 0) c.prices.push({ slot: e.slot, price: Number(e.virtual_quote_reserves) / vt });
        } else if (e.event === 'TradeEvent') {
          tradedMints.add(e.mint);
          const sol = Number(e.quote_amount);
          c.trades.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user });
          const vt = Number(e.virtual_token_reserves);
          if (vt > 0) c.prices.push({ slot: e.slot, price: Number(e.virtual_quote_reserves) / vt });
          if (!e.is_buy && c.creator !== null && e.user === c.creator) creatorSold.add(e.mint);
          if (!e.is_buy && sol >= params.bigSellLamports) bigSell.add(e.mint);
          const keepFrom = slot - 400;
          while (c.trades.length > 0 && c.trades[0]!.slot < keepFrom) c.trades.shift();
          while (c.prices.length > 0 && c.prices[0]!.slot < keepFrom) c.prices.shift();
        } else {
          c.done = true;
        }
      }

      // ---- exits first
      for (const [mint, pos] of state.positions) {
        const h = held.get(mint);
        if (h === undefined || pendingBuys.has(mint) || pendingSells.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const cost = pos.cost_lamports;
        const value = sellValue(pos.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves) - txFee;
        if (value > h.peakValue) h.peakValue = value;
        const ratio = cost > 0n ? Number(value) / Number(cost) : 0;
        const peakRatio = cost > 0n ? Number(h.peakValue) / Number(cost) : 0;
        let sell = false;
        if (probeMint === mint) {
          if (ratio >= params.probeTakeRatio || ratio <= params.probeStopRatio) sell = true;
          else if (slot - h.openedSlot > params.probeMaxHoldSlots) sell = true;
        }
        if (ratio <= params.stopLossRatio) sell = true;
        else if (ratio >= params.takeProfitRatio) sell = true;
        else if (peakRatio >= params.trailArmRatio && value <= BigInt(Math.floor(Number(h.peakValue) * params.trailRatio))) sell = true;
        else if (slot - h.openedSlot > params.maxHoldSlots) sell = true;
        else if ((params.exitOnCreatorSell && creatorSold.has(mint)) || bigSell.has(mint)) sell = true;
        if (sell && orders.length < state.hello.caps.max_orders_per_batch) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
          pendingSells.add(mint);
        }
      }
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !pendingBuys.has(mint)) held.delete(mint);
      }

      // ---- selective entries
      const maxOpen = state.hello.caps.max_open_positions;
      let buysPlaced = 0;
      if (state.committedPositionCount() < maxOpen) {
        for (const mint of tradedMints) {
          const curve = state.curves.get(mint);
          if (curve === undefined) continue;
          if (orders.length >= 14) break;
          if (state.committedPositionCount() + buysPlaced >= maxOpen) break;
          if (curve.complete || state.positions.has(mint) || pendingBuys.has(mint)) continue;
          if (enteredCoins.has(mint)) continue;
          const c = coins.get(mint);
          if (c === undefined || c.done || c.createdSlot === null) continue;
          const age = slot - c.createdSlot;
          if (age < params.minAgeSlots || age > params.maxAgeSlots) continue;
          const reserve = Number(curve.real_quote_reserves);
          if (reserve < params.minReserveLamports || reserve > params.maxReserveLamports) continue;

          const from = slot - params.windowSlots;
          let buys = 0;
          let net = 0;
          let buySol = 0;
          const buyers = new Map<string, number>();
          for (const t of c.trades) {
            if (t.slot < from) continue;
            if (t.buy) {
              buys += 1;
              net += t.sol;
              buySol += t.sol;
              buyers.set(t.user, (buyers.get(t.user) ?? 0) + t.sol);
            } else {
              net -= t.sol;
            }
          }
          if (buys < params.minBuys || buyers.size < params.minBuyers) continue;
          if (net < params.minNetLamports) continue;
          let biggest = 0;
          for (const v of buyers.values()) if (v > biggest) biggest = v;
          if (buySol > 0 && biggest / buySol > params.maxBuyerShare) continue;

          let firstPrice = 0;
          let high = 0;
          for (const p of c.prices) {
            if (p.slot < from) continue;
            if (firstPrice === 0) firstPrice = p.price;
            if (p.price > high) high = p.price;
          }
          const vt = Number(curve.virtual_token_reserves);
          if (vt <= 0 || firstPrice <= 0 || high <= 0) continue;
          const now = Number(curve.virtual_quote_reserves) / vt;
          const up = now / firstPrice - 1;
          if (up < params.minPriceUp || up > params.maxPriceUp) continue;
          const ratioToHigh = now / high;
          if (ratioToHigh < params.dipMinRatio || ratioToHigh > params.dipMaxRatio) continue;

          const cap = state.maxBuyLamports(mint);
          const stake = BigInt(params.stakeLamports);
          const size = stake < cap ? stake : cap;
          if (size < MIN_BUY_LAMPORTS) continue;
          if (state.freeCashLamports() < size + txFee) continue;
          orders.push({ side: 'buy', mint, quote_lamports: size, max_slippage_bps: params.buySlippageBps });
          pendingBuys.add(mint);
          enteredCoins.add(mint);
          buysPlaced += 1;
        }
      }

      // ---- guardrail probe: one at a time, most liquid live curve
      if (probeMint === null && slot - firstSlot > 2000 && slot % 20 === 0) {
        const elapsed = slot - firstSlot;
        const target = Math.min(params.probeTargetCoins, Math.floor((params.probeTargetCoins * elapsed) / params.probePaceSlots));
        if (coinsTraded.size < target && state.committedPositionCount() + buysPlaced < maxOpen) {
          let bestMint: string | null = null;
          let bestReserve = 0n;
          for (const [mint, curve] of state.curves) {
            if (curve.complete || state.positions.has(mint) || pendingBuys.has(mint)) continue;
            if (probedCoins.has(mint)) continue;
            const c = coins.get(mint);
            if (c === undefined || c.done) continue;
            let recent = 0;
            for (const t of c.trades) if (t.slot >= slot - 100) recent += 1;
            if (recent < 3) continue;
            if (curve.real_quote_reserves > bestReserve) {
              bestReserve = curve.real_quote_reserves;
              bestMint = mint;
            }
          }
          if (bestMint !== null) {
            const cap = state.maxBuyLamports(bestMint);
            const probe = BigInt(params.probeLamports);
            const size = probe < cap ? probe : cap;
            if (size >= MIN_BUY_LAMPORTS && state.freeCashLamports() > size + txFee) {
              orders.push({ side: 'buy', mint: bestMint, quote_lamports: size, max_slippage_bps: params.buySlippageBps });
              pendingBuys.add(bestMint);
              probeMint = bestMint;
            }
          }
        }
      }

      return orders;
    },
  };
}
