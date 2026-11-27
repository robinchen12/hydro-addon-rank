import {
    Context, Handler, Logger, Types, UserModel, query,
} from 'hydrooj';
import {
    DEFAULT_TOP, MAX_SCAN, PERIODS, Period, RankType,
    coinRank, hasCoin, hasPet, isPeriod, isRankType, petRank, solveRank,
} from './model';

const logger = new Logger('rank');

/**
 * 新版排行榜。
 *
 * 一张页面三张榜：
 *   做题榜   日榜 / 周榜 / 月榜 / 总榜（按窗口期内 AC 的题目数）
 *   硬币榜   装了硬币插件才出现
 *   宠物战力 装了宠物插件才出现
 *
 * 旧的 /ranking 会被这里接管并跳到新版（见下面 apply 里的 handler/before 钩子），
 * 顶部菜单里的「排名」与「评测记录」由 frontend 的隐藏名单负责隐藏。
 */

interface DisplayRow {
    rank: number;
    uid: number;
    value: number;
    valueText: string;
    subLabel: string;
    subText: string;
    at: Date | null;
    icon: string;
    udoc?: any;
}

function two(n: number) {
    return n < 10 ? `0${n}` : String(n);
}

function fmtTime(d: any) {
    if (!d) return '';
    const t = d instanceof Date ? d : new Date(d);
    if (Number.isNaN(t.getTime())) return '';
    return `${two(t.getMonth() + 1)}-${two(t.getDate())} ${two(t.getHours())}:${two(t.getMinutes())}`;
}

class RankHandler extends Handler {
    // 注意：这两个 @query 都是可选的（第三个参数 true），缺省时用形参上的默认值
    @query('type', Types.String, true)
    @query('period', Types.String, true)
    async get(domainId: string, typeRaw = 'solve', periodRaw = 'day') {
        const coinOn = hasCoin();
        const petOn = await hasPet();

        // 请求的榜单不可用（插件没装）就退回做题榜，避免出现空页
        let type: RankType = isRankType(typeRaw) ? typeRaw : 'solve';
        if (type === 'coin' && !coinOn) type = 'solve';
        if (type === 'pet' && !petOn) type = 'solve';

        const period: Period = isPeriod(periodRaw) ? periodRaw : 'day';

        const typeTabs = [
            { key: 'solve', label: '做题榜', hint: '按通过题目数' },
            ...(coinOn ? [{ key: 'coin', label: '硬币榜', hint: '按当前硬币余额' }] : []),
            ...(petOn ? [{ key: 'pet', label: '宠物战力榜', hint: '按出战宠物战力' }] : []),
        ];

        // ---- 取数 ----
        let ranked: DisplayRow[] = [];
        let brief = '';
        let emptyText = '';

        if (type === 'solve') {
            const raw = await solveRank(domainId, period, MAX_SCAN);
            brief = (PERIODS.find((p) => p.key === period) || PERIODS[0]).brief;
            emptyText = period === 'all'
                ? '还没有人通过题目，快去题库做题吧。'
                : `这段时间还没有人通过题目，快去抢第一个吧。`;
            ranked = raw.map((r, i) => ({
                rank: i + 1,
                uid: r.uid,
                value: r.solved,
                valueText: `${r.solved} 题`,
                subLabel: 'AC 提交',
                subText: `${r.acCount} 次`,
                at: r.lastAt,
                icon: '',
            }));
            // 并列处理：通过题数相同就是同名次
            let lastVal: number | null = null;
            let lastRank = 0;
            ranked.forEach((r, i) => {
                r.rank = (lastVal !== null && r.value === lastVal) ? lastRank : i + 1;
                lastVal = r.value;
                lastRank = r.rank;
            });
        } else if (type === 'coin') {
            const raw = await coinRank(MAX_SCAN);
            brief = '当前硬币余额，答题、比赛、老师发放都会增加硬币';
            emptyText = '还没有人拥有硬币。';
            ranked = raw.map((r, i) => ({
                rank: i + 1,
                uid: r.uid,
                value: r.coinNow,
                valueText: `${r.coinNow} 枚`,
                subLabel: '累计获得',
                subText: `${r.coinAll} 枚`,
                at: null,
                icon: '🪙',
            }));
        } else {
            const raw = await petRank(MAX_SCAN) || [];
            brief = '按每人最强（出战优先）宠物的战力排序，宠物等级与饱食/心情/健康都会影响战力';
            emptyText = '还没有人养宠物，去宠物商店领养一只吧。';
            ranked = raw.map((r, i) => ({
                rank: i + 1,
                uid: r.uid,
                value: r.power,
                valueText: `${r.power} 战力`,
                subLabel: `${r.petName} · Lv.${r.level}`,
                subText: `${r.wins} 胜`,
                at: null,
                icon: r.icon,
            }));
        }

        const top = ranked.slice(0, DEFAULT_TOP);
        const myUid = this.user._id;
        const me = myUid > 1 ? ranked.find((r) => r.uid === myUid) || null : null;
        const inTop = !!(me && top.some((r) => r.uid === me.uid));

        // ---- 用户名 ----
        const uids = Array.from(new Set([
            ...top.map((r) => r.uid),
            ...(me && !inTop ? [me.uid] : []),
        ]));
        const udict: any = uids.length ? await UserModel.getList(domainId, uids) : {};

        for (const r of top) r.udoc = udict[r.uid] || null;
        const meRow = (me && !inTop) ? { ...me, udoc: udict[me.uid] || this.user } : null;

        this.response.template = 'rank_main.html';
        this.response.body = {
            type,
            period,
            typeTabs,
            periods: type === 'solve' ? PERIODS : [],
            rows: top,
            brief,
            emptyText,
            total: ranked.length,
            maxValue: top.length ? Math.max(top[0].value, 0) : 0,
            me: meRow,
            inTop,
            meUid: myUid,
            loggedIn: myUid > 1,
            fmtTime,
        };
    }
}

export async function apply(ctx: Context) {
    ctx.Route('rank_main', '/rank', RankHandler);

    // 顶部菜单入口：放在原有「排名」之前；原有的排名 / 评测记录由 frontend 的隐藏名单屏蔽
    ctx.injectUI('Nav', 'rank_main', { prefix: 'rank', before: 'ranking' });

    ctx.i18n.load('zh', {
        rank_main: '排行榜',
    });

    /**
     * 「替代原来的排行榜」：旧的 /ranking 一律跳到新版。
     *
     * 为什么不能直接 ctx.Route('/ranking')：核心的这条路由先于插件注册，同路径的后来者会被挡住。
     * 为什么 handler/before 钩子不行：实测 DomainRankHandler 这条在 prepare 阶段就被跳过了，
     *   handler/before 根本不会被派发（见台账第 31 节的排查记录）。
     * 为什么原型替换也不行：它的 get 是实例上的属性，改原型上的 get 不影响实例（实测已排除）。
     * 最后用 handler/create —— 这个钩子对每条路由都会触发，此时把 response.redirect 设上；
     * 框架收尾时 redirect 的优先级高于渲染出来的 body，于是拿到真正的 302。
     * 另外还放了一份 templates/ranking.html 兜底（万一插件没被加载，用户仍会被送去新页面）。
     */
    ctx.on('handler/create', (h: any) => {
        try {
            if (h?.constructor?.name !== 'DomainRankHandler') return;
            h.response.redirect = typeof h.url === 'function' ? h.url('rank_main') : '/rank';
        } catch (e) {
            logger.warn('接管 /ranking 失败：%s', e?.message || e);
        }
    });

    logger.info('rank addon initialized');
}
