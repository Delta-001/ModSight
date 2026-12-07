/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Delta-001
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Message } from "@vencord/discord-types";
import { ChannelStore, MessageStore, SelectedChannelStore, showToast } from "@webpack/common";

import { captureEvidence } from "./capture";
import { Level, levelFor, ordinal } from "./ladder";
import { relayEvidence } from "./relay";
import { Category, isModGuild, SanctionAction, settings } from "./settings";
import { buildSlash, copySlash, pasteSlash, SlashResult } from "./slash";
import { addSanctionEvidence, ModSightData, SanctionRecord, upsertSanction } from "./store";
import { displayName, fillTemplate, insertInSanctionChannel, messageLink, openSanctionChannel, PASTE_KEY } from "./utils";

export interface MessageRef {
    id: string;
    channelId: string;
}

/** Choix du modérateur ; null ou absent = valeur prévue par le motif */
export interface SanctionInput {
    userId: string;
    categoryId: string;
    level?: number | null;
    duration?: string | null;
    reason?: string | null;
    evidenceIds: string[];
    origin?: MessageRef;
    /** Commande texte modifiée à la main */
    manualCommand?: string | null;
    /** Sanction en cours d'édition, exclue des compteurs de récidive */
    recordId?: string;
}

export interface SanctionPlan {
    category?: Category;
    /** Sanctions validées pour ce motif, et palier prévu (★) */
    priorForMotif: number;
    plannedLevel: number;
    level: number;
    /** Paliers proposés : ceux du motif, la récidive et le palier prévu */
    levels: number[];
    current?: Level;
    action?: SanctionAction;
    duration: string;
    reason: string;
    /** Sanctions validées de ce membre, tous motifs confondus */
    recidiveBefore: number;
    slash: SlashResult | null;
    command: string;
    report: string;
}

const approvedOf = (data: ModSightData, input: SanctionInput) =>
    data.sanctions.filter(s => s.userId === input.userId && s.status === "approved" && s.id !== input.recordId);

/** Calcule la sanction prévue : palier, commande (texte ou slash) et rapport. Sans effet de bord */
export function computeSanction(data: ModSightData, input: SanctionInput): SanctionPlan {
    const { guildId, categories, actions, reportTemplate } = settings.store;
    const category = categories.find(c => c.id === input.categoryId);
    const approved = approvedOf(data, input);
    const priorForMotif = approved.filter(s => s.categoryId === input.categoryId).length;
    const plannedLevel = priorForMotif + 1;
    const level = input.level ?? plannedLevel;
    const current = category && levelFor(category, level);
    const action = current && actions.find(a => a.id === current.step.action);
    const duration = (input.duration ?? current?.step.duration ?? "").trim();
    const reason = (input.reason ?? category?.reason ?? "").trim();
    const levels = category
        ? [...new Set([...category.steps.map((_, i) => i + 1), ...(category.repeat ? [category.steps.length + 1] : []), plannedLevel])].sort((a, b) => a - b)
        : [];

    const { origin } = input;
    const originLink = origin ? messageLink(guildId, origin.channelId, origin.id) : "";
    const proofLinks = data.evidence
        .filter(e => e.userId === input.userId && input.evidenceIds.includes(e.id))
        .map(e => messageLink(e.guildId, e.channelId, e.messageId));

    const vars: Record<string, string> = {
        id: input.userId,
        mention: `<@${input.userId}>`,
        pseudo: displayName(input.userId),
        durée: duration,
        raison: reason,
        preuves: [...new Set([originLink, ...proofLinks].filter(Boolean))].join(" "),
        message: originLink,
        salon: origin ? `<#${origin.channelId}>` : "",
        catégorie: category?.name ?? "",
        action: action?.name ?? "",
        niveau: category ? String(level) : "",
        commande: "",
        récidive: String(approved.length),
        date: new Date().toLocaleDateString("fr-FR")
    };
    const slash = action?.slash ? buildSlash(guildId, action.slash, vars) : null;
    const generated = action && !action.slash ? fillTemplate(action.command, vars) : "";
    const command = slash ? (slash.ok ? slash.text : "") : input.manualCommand ?? generated;
    const report = fillTemplate(reportTemplate, { ...vars, commande: command });

    return { category, priorForMotif, plannedLevel, level, levels, current, action, duration, reason, recidiveBefore: approved.length, slash, command, report };
}

/** Enregistre la sanction « en attente » (ou la met à jour si recordId existe déjà) */
export function recordSanction(plan: SanctionPlan, input: SanctionInput & { recordId: string; }, createdAt: number) {
    const { category } = plan;
    if (!category) return;
    const entry: SanctionRecord = {
        id: input.recordId,
        createdAt,
        userId: input.userId,
        userName: displayName(input.userId),
        categoryId: category.id,
        categoryName: category.name,
        color: category.color,
        actionName: plan.action?.name ?? "",
        level: plan.level,
        duration: plan.duration,
        reason: plan.reason,
        command: plan.command,
        slashPayload: plan.slash?.ok ? plan.slash.payload : undefined,
        report: plan.report,
        evidenceIds: input.evidenceIds,
        status: "pending"
    };
    upsertSanction(entry);
}

/** Message à capturer : celui d'origine, sinon le dernier du membre dans le salon ouvert */
export function findCaptureSource(userId: string, origin?: MessageRef): Message | undefined {
    if (origin) return MessageStore.getMessage(origin.channelId, origin.id);
    const channelId = SelectedChannelStore.getChannelId();
    if (!channelId || !isModGuild(ChannelStore.getChannel(channelId)?.guild_id)) return;
    const messages: Message[] = MessageStore.getMessages(channelId)?._array ?? [];
    return messages.findLast(m => m.author.id === userId);
}

/** Capture la preuve, la rattache à la sanction et l'envoie au salon des preuves ; renvoie l'ID de la preuve */
export async function captureForSanction(source: Message, plan: SanctionPlan, recordId: string) {
    const evidence = await captureEvidence(source, settings.store.guildId, { reuse: true });
    if (!evidence || !plan.category) return null;
    addSanctionEvidence(recordId, evidence.id);
    const { category, level, action, duration, reason } = plan;
    const summary = [category.name, ordinal(level), action && `${action.name}${duration ? " " + duration : ""}`, reason].filter(Boolean).join(" · ");
    relayEvidence(evidence, { sanction: summary });
    return evidence.id;
}

/** Ouvre le salon de sanction et y colle la commande (texte ou slash pré-rempli), sans l'envoyer */
export async function insertSanctionCommand(plan: SanctionPlan) {
    const { slash, command } = plan;
    if (!slash?.ok) return insertInSanctionChannel(command);

    // Copie de secours, faite tout de suite : si le collage automatique échoue, un collage manuel suffit
    copySlash(slash.text, slash.payload);
    if (!await openSanctionChannel()) return false;
    // Laisse la barre de message du salon se monter
    await new Promise(r => setTimeout(r, 300));

    const result = await pasteSlash(settings.store.sanctionChannelId, slash.text, slash.payload);
    if (result === "ok") showToast({ text: "Commande prête : vérifie les champs, puis Entrée." });
    else if (result === "draft") showToast({ text: `La barre contient déjà un message : vide-la, puis colle la commande (${PASTE_KEY}).` });
    else showToast({ text: `Le collage automatique n'a pas marché : colle la commande avec ${PASTE_KEY} dans la barre vide.` });
    return result === "ok";
}
