/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Delta-001
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Pont local vers ModSight Desktop (processus principal de Discord, chargé par native.ts).
// HTTP sur 127.0.0.1 uniquement, jeton aléatoire écrit dans <appData>/ModSight/bridge.json.

import { randomBytes, timingSafeEqual } from "crypto";
import { app, BrowserWindow, IpcMainInvokeEvent } from "electron";
import { mkdir, rm, writeFile } from "fs/promises";
import { createServer, IncomingMessage, Server, ServerResponse } from "http";
import { AddressInfo } from "net";
import { join } from "path";

export interface BridgeRequest {
    id: number;
    method: string;
    params: unknown;
}

export type BridgeReply = { ok: true; value: unknown; } | { ok: false; error: string; };

const RPC_TIMEOUT = 30_000;
const POLL_TIMEOUT = 20_000;
const MAX_BODY = 1024 * 1024;

const bridgeFile = () => join(app.getPath("appData"), "ModSight", "bridge.json");

let server: Server | undefined;
let token = "";
let nextId = 1;
let queue: BridgeRequest[] = [];
let waiter: { resolve(reqs: BridgeRequest[]): void; timer: ReturnType<typeof setTimeout>; } | undefined;
const pending = new Map<number, { resolve(reply: BridgeReply): void; timer: ReturnType<typeof setTimeout>; }>();
const sseClients = new Set<ServerResponse>();
let ping: ReturnType<typeof setInterval> | undefined;

function deliver() {
    if (!waiter || !queue.length) return;
    clearTimeout(waiter.timer);
    waiter.resolve(queue);
    waiter = undefined;
    queue = [];
}

function isAuthorized(req: IncomingMessage) {
    const given = Buffer.from(req.headers.authorization ?? "");
    const expected = Buffer.from(`Bearer ${token}`);
    return given.length === expected.length && timingSafeEqual(given, expected);
}

function send(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage) {
    return new Promise<string>((resolve, reject) => {
        let size = 0;
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => {
            size += c.length;
            if (size > MAX_BODY) {
                reject(new Error("Requête trop volumineuse"));
                req.destroy();
            } else chunks.push(c);
        });
        req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        req.on("error", reject);
    });
}

async function handle(req: IncomingMessage, res: ServerResponse) {
    // Un navigateur envoie toujours Origin : aucun site web ne peut utiliser le pont
    if (req.headers.origin) return send(res, 403, { ok: false, error: "Origine refusée" });
    if (!isAuthorized(req)) return send(res, 401, { ok: false, error: "Jeton invalide" });

    if (req.method === "GET" && req.url === "/events") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
        res.write(": ModSight\n\n");
        sseClients.add(res);
        req.on("close", () => sseClients.delete(res));
        return;
    }

    if (req.method === "POST" && req.url === "/rpc") {
        let call: { method?: unknown; params?: unknown; };
        try {
            call = JSON.parse(await readBody(req));
        } catch (e: any) {
            return send(res, 400, { ok: false, error: String(e?.message ?? "JSON invalide") });
        }
        if (typeof call.method !== "string") return send(res, 400, { ok: false, error: "Méthode manquante" });

        const id = nextId++;
        const reply = await new Promise<BridgeReply>(resolve => {
            const timer = setTimeout(() => {
                pending.delete(id);
                queue = queue.filter(r => r.id !== id);
                resolve({ ok: false, error: "Discord ne répond pas : vérifie qu'il est ouvert et que le pont est activé dans ModSight." });
            }, RPC_TIMEOUT);
            pending.set(id, { resolve, timer });
            queue.push({ id, method: call.method as string, params: call.params });
            deliver();
        });
        return send(res, reply.ok ? 200 : 500, reply);
    }

    send(res, 404, { ok: false, error: "Introuvable" });
}

/** Démarre le pont et publie port et jeton pour l'app ; sans effet s'il tourne déjà */
export async function startBridge(_: IpcMainInvokeEvent): Promise<{ ok: true; port: number; } | { ok: false; error: string; }> {
    if (server?.listening) return { ok: true, port: (server.address() as AddressInfo).port };
    token = randomBytes(32).toString("hex");
    try {
        server = createServer((req, res) => void handle(req, res).catch(() => send(res, 500, { ok: false, error: "Erreur interne" })));
        await new Promise<void>((resolve, reject) => {
            server!.once("error", reject);
            server!.listen(0, "127.0.0.1", resolve);
        });
        const { port } = server.address() as AddressInfo;
        const file = bridgeFile();
        await mkdir(join(file, ".."), { recursive: true });
        await writeFile(file, JSON.stringify({ port, token, pid: process.pid }), { mode: 0o600 });
        ping = setInterval(() => sseClients.forEach(c => c.write(": ping\n\n")), 25_000);
        return { ok: true, port };
    } catch (e: any) {
        server?.close();
        server = undefined;
        return { ok: false, error: String(e?.message ?? e) };
    }
}

export async function stopBridge(_: IpcMainInvokeEvent) {
    clearInterval(ping);
    for (const c of sseClients) c.end();
    sseClients.clear();
    for (const [id, p] of pending) {
        clearTimeout(p.timer);
        p.resolve({ ok: false, error: "Pont arrêté" });
        pending.delete(id);
    }
    queue = [];
    await new Promise<void>(resolve => server ? server.close(() => resolve()) : resolve());
    server = undefined;
    await rm(bridgeFile(), { force: true });
}

/** Attente longue du renderer : renvoie les requêtes en attente, ou [] au bout de 20 s */
export function nextRequests(_: IpcMainInvokeEvent): Promise<BridgeRequest[]> {
    // Un seul renderer écoute : après un rechargement, l'ancienne attente est libérée
    if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve([]);
    }
    return new Promise(resolve => {
        waiter = { resolve, timer: setTimeout(() => { waiter = undefined; resolve([]); }, POLL_TIMEOUT) };
        deliver();
    });
}

export function respond(_: IpcMainInvokeEvent, id: number, reply: BridgeReply) {
    const p = pending.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    pending.delete(id);
    p.resolve(reply);
}

/** Pousse un évènement à l'app (SSE) */
export function emitBridgeEvent(_: IpcMainInvokeEvent, event: string, data: unknown) {
    const line = `event: ${event}\ndata: ${JSON.stringify(data ?? null)}\n\n`;
    for (const c of sseClients) c.write(line);
}

/** Met la fenêtre de Discord au premier plan */
export function focusDiscord(_: IpcMainInvokeEvent) {
    // La fenêtre principale, pas une fenêtre détachée (popout)
    const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && /discord\.com\/(app|channels)/.test(w.webContents.getURL()));
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    if (process.platform === "darwin") app.focus({ steal: true });
}
