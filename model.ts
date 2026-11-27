import { Logger, db, STATUS } from 'hydrooj';

const logger = new Logger('rank');

/**
 * 新版排行榜的数据层。
 *
 * 三张榜，各自独立取数，互不依赖：
 *   做题榜   —— 数「窗口期内 AC 的题目数」（按 record 集合聚合，去重 pid）
 *   硬币榜   —— 直接读 user.coin_now（当前余额），副列显示 coin_all（累计获得）
 *   宠物战力 —— 读 pet.pets，用宠物插件自己的公式算战力（跨插件，取不到就整张榜隐藏）
 *
 * 时间窗口用服务器本地时区换算，和用户「今天/本周/本月」的直觉一致。
 */

export const RECORD_COLL = 'record';
export const PET_COLL = 'pet.pets';
export const USER_COLL = 'user';

/** 榜单默认展示多少名 */
export const DEFAULT_TOP = 50;
/** 参与排名的用户最多扫描多少（防止极端情况下聚合太大） */
export const MAX_SCAN = 1000;

export type Period = 'day' | 'week' | 'month' | 'all';
export type RankType = 'solve' | 'coin' | 'pet';

export const PERIODS: { key: Period; label: string; brief: string }[] = [
    { key: 'day', label: '日榜', brief: '今天 0 点起' },
    { key: 'week', label: '周榜', brief: '本周一 0 点起' },
    { key: 'month', label: '月榜', brief: '本月 1 日起' },
    { key: 'all', label: '总榜', brief: '全部时间' },
];

export function isPeriod(v: any): v is Period {
    return PERIODS.some((p) => p.key === v);
}

export function isRankType(v: any): v is RankType {
    return v === 'solve' || v === 'coin' || v === 'pet';
}

/**
 * 时间窗口的起点（服务器本地时区）。
 * day  = 今天 00:00
 * week = 本周一 00:00（周一是一周的第一天）
 * month= 本月 1 日 00:00
 * all  = null（不限）
 */
export function periodStart(p: Period, now = new Date()): Date | null {
    if (p === 'all') return null;
    const d = new Date(now.getTime());
    d.setHours(0, 0, 0, 0);
    if (p === 'week') d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    else if (p === 'month') d.setDate(1);
    return d;
}

// ------------------------------------------------------------------ 做题榜

export interface SolveRow {
    uid: number;
    /** 通过题目数（去重后的 pid 数）—— 主指标 */
    solved: number;
    /** AC 提交次数 —— 同样通过题数时，提交越少越靠前 */
    acCount: number;
    /** 最近一次 AC 时间 —— 再平局时，越早达成越靠前 */
    lastAt: Date | null;
}

/**
 * 按 AC 记录聚合出窗口期内的「通过题数」。
 * 只统计 uid > 1（排除 Guest 与系统号），只算 status = AC。
 */
export async function solveRank(domainId: string, period: Period, scan = MAX_SCAN): Promise<SolveRow[]> {
    const start = periodStart(period);
    const match: any = {
        domainId,
        status: STATUS.STATUS_ACCEPTED,
        uid: { $gt: 1 },
    };
    if (start) match.judgeAt = { $gte: start };

    const rows = await db.collection(RECORD_COLL).aggregate([
        { $match: match },
        // 先按 (用户, 题目) 去重，数出每个人过掉了哪些题
        {
            $group: {
                _id: { uid: '$uid', pid: '$pid' },
                ac: { $sum: 1 },
                last: { $max: '$judgeAt' },
            },
        },
        {
            $group: {
                _id: '$_id.uid',
                solved: { $sum: 1 },
                acCount: { $sum: '$ac' },
                lastAt: { $max: '$last' },
            },
        },
        { $sort: { solved: -1, acCount: 1, lastAt: 1 } },
        { $limit: scan },
    ]).toArray() as any[];

    return rows.map((r) => ({
        uid: r._id,
        solved: r.solved || 0,
        acCount: r.acCount || 0,
        lastAt: r.lastAt || null,
    }));
}

// ------------------------------------------------------------------ 硬币榜

export interface CoinRow {
    uid: number;
    coinNow: number;
    coinAll: number;
}

/** 当前余额从高到低；没碰过硬币系统的账号（字段不存在）不参与 */
export async function coinRank(scan = MAX_SCAN): Promise<CoinRow[]> {
    const rows = await db.collection(USER_COLL).find(
        { _id: { $gt: 1 }, coin_now: { $exists: true, $ne: null } },
        { projection: { coin_now: 1, coin_all: 1 } },
    ).sort({ coin_now: -1, coin_all: -1, _id: 1 }).limit(scan).toArray() as any[];

    return rows
        .map((r) => ({
            uid: r._id,
            coinNow: Number(r.coin_now) || 0,
            coinAll: Number(r.coin_all) || 0,
        }))
        // 有硬币的先排，全是 0 的按 uid 稳定排序
        .sort((a, b) => b.coinNow - a.coinNow || b.coinAll - a.coinAll || a.uid - b.uid);
}

// --------------------------------------------------------------- 宠物战力榜

export interface PetRow {
    uid: number;
    petName: string;
    species: string;
    icon: string;
    level: number;
    power: number;
    wins: number;
    active: boolean;
}

/** 宠物插件是否在（能 import 到模型就算在）；结果缓存，取不到就不再重试 */
let petModCache: any;
export async function loadPetModule(): Promise<any> {
    if (petModCache !== undefined) return petModCache;
    try {
        // 跨插件引用：pet 与本插件同处 addons 目录下（没装 pet 时这里会抛错，被下面的 catch 吞掉）。
        // 必须用 require 而不是 import()：本实例的 Hydro 是 CJS 加载链路，
        // import() 会走 ESM 解析，既补不了 .ts 后缀、也解析不了 'hydrooj' 这种虚拟包名。
        // @ts-ignore 本仓库不做类型检查，这里按运行时写法处理
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const m: any = require('../pet/model');
        petModCache = (m && typeof m.power === 'function') ? m : null;
        if (!petModCache) logger.warn('pet/model 加载了但没有 power 导出');
    } catch (e) {
        logger.warn('无法加载 pet/model：%s', e?.message || e);
        petModCache = null;
    }
    return petModCache;
}

export async function hasPet(): Promise<boolean> {
    return !!(await loadPetModule());
}

function iconOf(mod: any, species: string) {
    const list = mod?.SPECIES;
    if (Array.isArray(list)) {
        const s = list.find((x: any) => x.key === species);
        if (s && s.icon) return s.icon;
    }
    return '🐾';
}

/**
 * 每个用户取一只「代表宠物」：出战的优先，没有出战就取战力最高的。
 * 战力沿用宠物插件自己的公式（等级 + 四维状态都算进去），并按当前时间结算一次衰减，
 * 这样「好久没喂的宠物」在这张榜上也是虚弱的，与宠物页看到的数值一致。
 */
export async function petRank(scan = MAX_SCAN): Promise<PetRow[] | null> {
    const mod = await loadPetModule();
    if (!mod) return null;

    const pets = await db.collection(PET_COLL).find({}).toArray() as any[];
    const best = new Map<number, PetRow>();

    for (const raw of pets) {
        let scored = raw;
        try {
            scored = { ...raw, ...mod.decay(raw) };
        } catch (e) { /* 结算失败就用存的原值 */ }

        let power = 0;
        try {
            power = mod.power(scored);
        } catch (e) { /* 算不出来就当 0 分，不挡整张榜 */ }

        const row: PetRow = {
            uid: raw.uid,
            petName: raw.name || '（无名）',
            species: raw.species || '',
            icon: iconOf(mod, raw.species),
            level: raw.level || 1,
            power,
            wins: raw.wins || 0,
            active: !!raw.active,
        };
        const cur = best.get(raw.uid);
        if (!cur) best.set(raw.uid, row);
        else if ((row.active && !cur.active) || (row.active === cur.active && row.power > cur.power)) {
            best.set(raw.uid, row);
        }
    }

    return Array.from(best.values())
        .sort((a, b) => b.power - a.power || b.wins - a.wins || a.uid - b.uid)
        .slice(0, scan);
}

// ------------------------------------------------------------------ 能力探测

/** 硬币插件在不在 */
export function hasCoin(): boolean {
    const m = (global as any).Hydro?.model?.coin;
    return !!(m && typeof m.decr === 'function');
}

// ------------------------------------------------------------------ 通用

/** 给一组行标上名次（并列同名次） */
export function withRank<T extends { uid: number }>(rows: T[], valueOf: (r: T) => number) {
    const out: (T & { rank: number })[] = [];
    let lastValue: number | null = null;
    let lastRank = 0;
    rows.forEach((r, i) => {
        const v = valueOf(r);
        const rank = (lastValue !== null && v === lastValue) ? lastRank : i + 1;
        lastValue = v;
        lastRank = rank;
        out.push({ ...r, rank });
    });
    return out;
}
