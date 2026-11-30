import makeWASocket, {
    DisconnectReason,
    useMultiFileAuthState,
    fetchLatestWaWebVersion
} from "@whiskeysockets/baileys";

import qrcode from "qrcode-terminal";
import pino from "pino";
import path from "path";
import { fileURLToPath } from "url";

import BaseEngine from "./BaseEngine.js";
import STATUS from "../constants/status.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const AUTH_FOLDER = path.resolve(
    __dirname,
    "../../auth_info"
);

export default class WhatsAppEngine extends BaseEngine {
    constructor(onStatusChange = () => {}) {
        super("WhatsApp Engine");

        this.socket = null;
        this.reconnectTimer = null;
        this.reconnectDelay = 5000;

        this.stopping = false;
        this.connecting = false;

        this.engineManager = null;
        this.onStatusChange = onStatusChange;

        this.logger = pino({
            level: "info"
        });
    }

    // UPDATE ENGINE STATUS
    updateStatus(status, error = null) {
        this.status = status;
        this.error = error;

        this.onStatusChange(status, error);
    }

    // START ENGINE
    async start() {
        if (
            this.status === STATUS.STARTING ||
            this.status === STATUS.ONLINE
        ) {
            return;
        }

        this.stopping = false;

        this.updateStatus(STATUS.STARTING);

        await this.connect();
    }

    // CONNECT TO WHATSAPP
    async connect() {
        if (this.connecting || this.stopping) {
            return;
        }

        this.connecting = true;

        try {
            console.log(
                "WHATSAPP: FETCHING LATEST WEB VERSION..."
            );

            const latestVersion =
                await fetchLatestWaWebVersion();

            console.log(
                "WHATSAPP WEB VERSION:",
                latestVersion.version.join(".")
            );

            const { state, saveCreds } =
                await useMultiFileAuthState(AUTH_FOLDER);

            if (this.stopping) {
                this.connecting = false;
                return;
            }

            const socket = makeWASocket({
                version: latestVersion.version,
                auth: state,
                logger: this.logger,
                markOnlineOnConnect: false,
	        connectTimeoutMs: 60000,
		defaultQueryTimeoutMs: 60000,
		keepAliveIntervalMs: 25000
            });

            this.socket = socket;

            socket.ev.on("creds.update", saveCreds);

            socket.ev.on(
                "connection.update",
                update => {
                    this.handleConnectionUpdate(
                        update,
                        socket
                    );
                }
            );

            // INCOMING MESSAGE HANDLER
            socket.ev.on(
                "messages.upsert",
                ({ messages, type }) => {
                    if (type !== "notify") return;

                    for (const message of messages) {
                        if (
                            !message.message ||
                            message.key.fromMe
                        ) {
                            continue;
                        }

                        try {
                            const eventEngine =
                                this.engineManager?.get("event");

                            eventEngine?.emit(
                                "whatsapp.message",
                                message
                            );
                        } catch (error) {
                            console.error(
                                "Message event error:",
                                error
                            );
                        }
                    }
                }
            );

            this.connecting = false;

        } catch (error) {
            this.connecting = false;

            if (!this.stopping) {
                this.updateStatus(
                    STATUS.FAILED,
                    error
                );

                console.error(
                    "WHATSAPP INITIALIZATION ERROR:",
                    error
                );
            }

            throw error;
        }
    }

    // HANDLE CONNECTION EVENTS
    async handleConnectionUpdate(update, socket) {
        const {
            connection,
            lastDisconnect,
            qr
        } = update;

        if (
            socket !== this.socket ||
            this.stopping
        ) {
            return;
        }

        // QR CODE
        if (qr) {
            console.log(
                "\n================================"
            );

            console.log(
                " SCAN WITH YOUR WHATSAPP PHONE"
            );

            console.log(
                "================================\n"
            );

            qrcode.generate(qr, {
                small: true
            });
        }

        // CONNECTING
        if (connection === "connecting") {
            console.log(
                "WHATSAPP: CONNECTING..."
            );

            this.updateStatus(STATUS.STARTING);
        }

        // CONNECTED
        if (connection === "open") {
            this.updateStatus(STATUS.ONLINE);

            console.log(
                "\nWHATSAPP CONNECTED SUCCESSFULLY!"
            );

            console.log(
                "DARK VOID WHATSAPP ENGINE ONLINE\n"
            );
        }

        // DISCONNECTED
        if (connection === "close") {
            const error = lastDisconnect?.error;

            const statusCode =
                error?.output?.statusCode;

            console.error(
                "\n========== WHATSAPP DISCONNECT =========="
            );

            console.error(
                "Error:",
                error?.message || "Unknown"
            );

            console.error(
                "Status code:",
                statusCode ?? "Unavailable"
            );

            console.error(
                "Disconnect reason:",
                DisconnectReason[statusCode] || "Unknown"
            );

            console.error(
                "=========================================\n"
            );

            this.socket = null;

            this.updateStatus(
                STATUS.OFFLINE,
                error || null
            );

            if (
                statusCode === DisconnectReason.loggedOut
            ) {
                console.error(
                    "WhatsApp logged out. Manual re-authentication required."
                );

                return;
            }

            if (!this.stopping) {
                this.scheduleReconnect();
            }
        }
    }

    // AUTOMATIC RECONNECTION
    scheduleReconnect() {
        if (
            this.reconnectTimer ||
            this.stopping
        ) {
            return;
        }

        console.log(
            `Reconnecting WhatsApp in ${this.reconnectDelay / 1000} seconds...`
        );

        this.reconnectTimer = setTimeout(
            async () => {
                this.reconnectTimer = null;

                if (this.stopping) return;

                this.updateStatus(STATUS.STARTING);

                try {
                    await this.connect();
                } catch (error) {
                    console.error(
                        "RECONNECTION ERROR:",
                        error.message
                    );

                    this.scheduleReconnect();
                }
            },
            this.reconnectDelay
        );
    }

    // SEND TEXT MESSAGE
    async sendText(jid, text) {
        if (
            !this.socket ||
            this.status !== STATUS.ONLINE
        ) {
            throw new Error(
                "WhatsApp is not connected."
            );
        }

        if (
            typeof jid !== "string" ||
            !jid.trim()
        ) {
            throw new TypeError(
                "A valid WhatsApp JID is required."
            );
        }

        if (
            typeof text !== "string" ||
            !text.trim()
        ) {
            throw new TypeError(
                "Message text cannot be empty."
            );
        }

        return await this.socket.sendMessage(
            jid,
            { text }
        );
    }

    // GET SOCKET
    getSocket() {
        return this.socket;
    }

    // STOP ENGINE
    async stop() {
        this.stopping = true;

        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }

        const socket = this.socket;
        this.socket = null;

        if (socket) {
            socket.end(
                new Error(
                    "DARK VOID WhatsApp Engine stopped"
                )
            );
        }

        this.updateStatus(STATUS.OFFLINE);

        console.log(
            "WhatsApp Engine stopped."
        );
    }
}
