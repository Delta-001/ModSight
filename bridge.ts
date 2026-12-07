/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Delta-001
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Côté Discord du pont vers ModSight Desktop : reçoit les requêtes de l'app et y répond
// avec les données locales. Aucune requête à l'API Discord n'est faite ici.

import { openUserProfile } from "@utils/discord";
import { Logger } from "@utils/Logger";
import { findByPropsLazy } from "@webpack";
import { ChannelStore, GuildMemberStore, GuildRoleStore, GuildStore, MessageStore, SelectedChannelStore, SnowflakeUtils, UserStore, VoiceStateStore } from "@webpack/common";

import { getStoredAttachment, Native } from "./capture";
import { levelFor, ordinal } from "./ladder";
import { relayEvidence, relaySanction, relayWatch } from "./relay";
import { captureForSanction, computeSanction, findCaptureSource, insertSanctionCommand, recordSanction, SanctionInput } from "./sanction";
import { isModGuild, settings } from "./settings";
import { countApproved, getData, newId, SanctionStatus, setSanctionStatus, setWatched, unwatch } from "./store";
import { avatarUrl, channelName, displayName, goToChannel } from "./utils";

const logger = new Logger("ModSight");

// Discord ouvre sa « Mod View » (fiche de modération du membre) dans le panneau latéral du serveur
const SidebarActions = findByPropsLazy("openGuildSidebar", "closeGuildSidebar");
const GUILD_MEMBER_MOD_VIEW = 4;
const MOD_VIEW_MESSAGE_HISTORY = 2;

export interface DragContext {
    userId: string;
    channelId?: string;
    messageId?: string;
    at: number;
}

let lastDrag: DragContext | undefined;
let running = false;

const LAST_DRAG_TTL = 30_000;

function emit(event: string, data?: unknown) {
    if (running) Native?.emitBridgeEvent(event, data);
}

// Glisser depuis Discord

const AVATAR_ID = /\/(?:avatars|users)\/(\d{17,20})\//;

/** Remonte les props React d'un élément pour y trouver un membre ou un message (lecture seule) */
function fromFiber(el: Element) {
    const key = Object.keys(el).find(k => k.startsWith("__reactFiber$"));
    let fiber = key ? (el as any)[key] : null;
    for (let i = 0; fiber && i < 40; i++, fiber = fiber.return) {
        const p = fiber.memoizedProps;
        if (!p || typeof p !== "object") continue;
        if (p.user?.id) return { userId: String(p.user.id) };
        if (p.message?.author?.id) return { userId: String(p.message.author.id), messageId: p.message.id, channelId: p.message.channel_id };
        if (typeof p.userId === "string") return { userId: p.userId };
    }
}

function onDragStart(e: DragEvent) {
    const target = e.target instanceof Element ? e.target : (e.target as Node | null)?.parentElement;
    if (!target || !isModGuild(ChannelStore.getChannel(SelectedChannelStore.getChannelId())?.guild_id)) return;

    let ctx: Omit<DragContext, "at"> | undefined;
    const row = target.closest('[id^="chat-messages-"]');
    const [, channelId, messageId] = row?.id.match(/^chat-messages-(\d+)-(\d+)$/) ?? [];
    const message = channelId && messageId ? MessageStore.getMessage(channelId, messageId) : undefined;
    const avatar = target instanceof HTMLImageElement ? target.src.match(AVATAR_ID)?.[1] : undefined;

    if (avatar) ctx = { userId: avatar, ...(message?.author.id === avatar && { channelId, messageId }) };
    else if (message) ctx = { userId: message.author.id, channelId, messageId };
    else ctx = fromFiber(target);
    if (!ctx) return;

    lastDrag = { ...ctx, at: Date.now() };
    e.dataTransfer?.setData("application/x-modsight", JSON.stringify(lastDrag));
    emit("drag-start", lastDrag);
}

const onDragEnd = () => emit("drag-end");

// Données envoyées à l'app

const ID = /^\d{17,20}$/;

/** Retrouve un membre (et un message) à partir de ce qui a été déposé dans l'app */
function resolve({ text, modsight }: { text?: string; modsight?: DragContext; }) {
    if (modsight?.userId && ID.test(modsight.userId)) return modsight;
    const value = (text ?? "").trim();

    const link = value.match(/channels\/(\d+|@me)\/(\d+)\/(\d+)/);
    if (link) {
        const message = MessageStore.getMessage(link[2], link[3]);
        if (message) return { userId: message.author.id, channelId: link[2], messageId: link[3] };
    }
    const id = value.match(/<@!?(\d{17,20})>/)?.[1] ?? value.match(AVATAR_ID)?.[1] ?? (ID.test(value) ? value : undefined);
    if (id) return { userId: id };

    // Glisser sans données exploitables (texte sélectionné…) : on reprend le dernier glisser vu dans Discord
    if (lastDrag && Date.now() - lastDrag.at < LAST_DRAG_TTL) return lastDrag;
    return null;
}

function status() {
    const { guildId, sanctionChannelId } = settings.store;
    const me = UserStore.getCurrentUser();
    return {
        guild: guildId ? { id: guildId, name: GuildStore.getGuild(guildId)?.name ?? null } : null,
        sanctionChannel: sanctionChannelId && ChannelStore.getChannel(sanctionChannelId) ? channelName(sanctionChannelId) : null,
        me: me ? { id: me.id, username: me.username } : null
    };
}

function member(userId: string) {
    const { guildId } = settings.store;
    const user = UserStore.getUser(userId);
    const m = GuildMemberStore.getMember(guildId, userId);
    const roles = m ? GuildRoleStore.getManyRoles(guildId, m.roles).filter(Boolean).sort((a, b) => b.position - a.position) : [];
    const voiceId = VoiceStateStore.getVoiceState(guildId, userId)?.channelId;
    const data = getData();
    const watched = data.watched[userId];
    return {
        id: userId,
        username: user?.username ?? null,
        displayName: displayName(userId),
        avatar: avatarUrl(userId, 128),
        bot: !!user?.bot,
        createdAt: SnowflakeUtils.extractTimestamp(userId),
        inGuild: !!m,
        joinedAt: m?.joinedAt ? new Date(m.joinedAt).getTime() : null,
        timeoutUntil: m?.communicationDisabledUntil ? new Date(m.communicationDisabledUntil).getTime() : null,
        roles: roles.map(r => ({ id: r.id, name: r.name, color: r.colorString ?? null })),
        voice: voiceId ? { id: voiceId, name: channelName(voiceId) } : null,
        watched: watched ? { reason: watched.reason, addedAt: watched.addedAt, lastActivity: watched.lastActivity ?? null } : null,
        recidive: countApproved(data, userId),
        pending: data.sanctions.filter(s => s.userId === userId && s.status === "pending").length
    };
}

function evidenceList(userId: string) {
    return getData().evidence.filter(e => e.userId === userId).map(e => ({
        id: e.id,
        createdAt: e.createdAt,
        channel: channelName(e.channelId),
        channelId: e.channelId,
        messageId: e.messageId,
        deleted: !!e.deleted,
        messages: e.messages.map(m => ({
            id: m.id,
            authorName: m.authorName,
            authorId: m.authorId,
            content: m.content,
            timestamp: m.timestamp,
            target: !!m.target,
            edited: m.edited,
            deleted: !!m.deleted,
            attachments: m.attachments.map(a => ({ id: a.id, filename: a.filename, mime: a.mime, size: a.size, stored: a.stored, url: a.url }))
        }))
    }));
}

async function attachment(id: string) {
    const stored = await getStoredAttachment(id);
    if (!stored) return null;
    let binary = "";
    for (let i = 0; i < stored.bytes.length; i += 0x8000) binary += String.fromCharCode(...stored.bytes.subarray(i, i + 0x8000));
    return { mime: stored.mime, base64: btoa(binary) };
}

/** Aperçu de la sanction pour l'app : mêmes calculs que la fenêtre de sanction */
function preview(input: SanctionInput) {
    const plan = computeSanction(getData(), input);
    const { category, current, action, slash } = plan;
    const { actions } = settings.store;
    return {
        categoryId: category?.id ?? null,
        hint: category?.hint ?? null,
        priorForMotif: plan.priorForMotif,
        plannedLevel: plan.plannedLevel,
        level: plan.level,
        levels: category ? plan.levels.map(n => {
            const l = levelFor(category, n);
            const a = actions.find(x => x.id === l.step.action);
            return { level: n, label: ordinal(n), action: a ? `${a.emoji} ${a.name}` : "Consigne", duration: l.step.duration ?? "" };
        }) : [],
        stepLabel: current?.label ?? null,
        note: current?.step.note ?? null,
        action: action ? { name: action.name, emoji: action.emoji, slash: !!action.slash } : null,
        missingAction: !!current?.step.action && !action,
        duration: plan.duration,
        reason: plan.reason,
        command: plan.command,
        slash: slash && (slash.ok ? { ok: true, text: slash.text, skipped: slash.skipped } : { ok: false, error: slash.error }),
        report: plan.report,
        captureSource: !!findCaptureSource(input.userId, input.origin),
        autoCapture: !!category?.autoCapture
    };
}

/** Enregistre la sanction, capture la preuve si demandé, puis colle la commande dans #sanction (Discord au premier plan) */
async function insert({ input, capture }: { input: SanctionInput; capture: boolean; }) {
    const plan = computeSanction(getData(), input);
    if (!plan.category) throw new Error("Motif introuvable");
    const recordId = newId();
    const source = capture ? findCaptureSource(input.userId, input.origin) : undefined;
    const evidenceId = source ? await captureForSanction(source, plan, recordId) : null;
    const evidenceIds = evidenceId && !input.evidenceIds.includes(evidenceId) ? [...input.evidenceIds, evidenceId] : input.evidenceIds;
    recordSanction(plan, { ...input, evidenceIds, recordId }, Date.now());
    await Native?.focusDiscord();
    return { inserted: plan.command ? await insertSanctionCommand(plan) : false, recordId };
}

/** Enregistre la sanction et renvoie le texte à copier (commande ou rapport) */
function copy({ input, what }: { input: SanctionInput; what: "command" | "report"; }) {
    const plan = computeSanction(getData(), input);
    if (!plan.category) throw new Error("Motif introuvable");
    recordSanction(plan, { ...input, recordId: newId() }, Date.now());
    return what === "report" ? plan.report : plan.command;
}

function changeStatus({ id, status }: { id: string; status: SanctionStatus; }) {
    const s = getData().sanctions.find(x => x.id === id);
    if (!s || s.status === status) return;
    setSanctionStatus(id, status);
    if (status !== "pending") relaySanction(s, status);
}

/** Ouvre la Mod View de Discord sur l'historique des messages du membre */
async function openModView({ userId }: { userId: string; }) {
    const { guildId, sanctionChannelId } = settings.store;
    await Native?.focusDiscord();
    let channelId = SelectedChannelStore.getChannelId();
    if (!isModGuild(ChannelStore.getChannel(channelId)?.guild_id)) {
        channelId = sanctionChannelId;
        if (!channelId || !ChannelStore.getChannel(channelId)) throw new Error("Ouvre d'abord un salon du serveur modéré.");
        goToChannel(channelId);
        await new Promise(r => setTimeout(r, 400));
    }
    SidebarActions.openGuildSidebar({
        guildId,
        baseChannelId: channelId,
        sidebarType: GUILD_MEMBER_MOD_VIEW,
        details: { userId, guildId, modViewPanel: MOD_VIEW_MESSAGE_HISTORY }
    });
}

const METHODS: Record<string, (params: any) => unknown> = {
    status,
    resolve,
    member: ({ userId }) => member(userId),
    sanctions: ({ userId }) => getData().sanctions.filter(s => s.userId === userId),
    setSanctionStatus: changeStatus,
    evidence: ({ userId }) => evidenceList(userId),
    attachment: ({ id }) => attachment(id),
    sendEvidence: ({ id }) => {
        const e = getData().evidence.find(x => x.id === id);
        return e ? relayEvidence(e, { force: true }) : false;
    },
    motifs: () => ({
        categories: settings.store.categories.map(({ id, name, emoji, color, autoCapture }) => ({ id, name, emoji, color, autoCapture: !!autoCapture })),
        actions: settings.store.actions.map(({ id, name, emoji }) => ({ id, name, emoji }))
    }),
    preview,
    insert,
    copy,
    watch: ({ userId, reason }) => {
        const added = !getData().watched[userId];
        setWatched(userId, reason ?? "", displayName(userId), VoiceStateStore.getVoiceState(settings.store.guildId, userId)?.channelId ?? null);
        if (added) relayWatch(userId, true, reason);
    },
    unwatch: ({ userId }) => {
        unwatch(userId);
        relayWatch(userId, false);
    },
    openModView,
    openProfile: async ({ userId }) => {
        await Native?.focusDiscord();
        await openUserProfile(userId);
    },
    jump: async ({ channelId, messageId }) => {
        await Native?.focusDiscord();
        goToChannel(channelId, messageId);
    }
};

async function handle(id: number, method: string, params: unknown) {
    const fn = METHODS[method];
    try {
        if (!fn) throw new Error(`Méthode inconnue : ${method}`);
        if (!settings.store.guildId && method !== "status") throw new Error("Aucun serveur configuré dans ModSight.");
        const value = await fn(params ?? {});
        Native!.respond(id, { ok: true, value: value ?? null });
    } catch (e: any) {
        Native!.respond(id, { ok: false, error: String(e?.message ?? e) });
    }
}

async function loop() {
    while (running) {
        const requests = await Native!.nextRequests().catch(() => []);
        for (const r of requests) void handle(r.id, r.method, r.params);
    }
}

export async function startBridge() {
    if (running || !Native) return;
    const res = await Native.startBridge();
    if (!res.ok) return logger.error("Pont ModSight Desktop impossible à démarrer :", res.error);
    running = true;
    document.addEventListener("dragstart", onDragStart, true);
    document.addEventListener("dragend", onDragEnd, true);
    void loop();
}

export async function stopBridge() {
    if (!running) return;
    running = false;
    document.removeEventListener("dragstart", onDragStart, true);
    document.removeEventListener("dragend", onDragEnd, true);
    lastDrag = undefined;
    await Native?.stopBridge();
}

/** Prévient l'app qu'une donnée a changé, pour qu'elle se rafraîchisse */
export const notifyBridgeChange = (userId?: string) => emit("changed", { userId: userId ?? null });
