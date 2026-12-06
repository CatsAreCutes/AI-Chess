const http = require("http");
const fs = require("fs");
const path = require("path");
const { Chess } = require("chess.js");

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.GROQ_API_KEY;
const MODEL = process.env.GROQ_MODEL || "openai/gpt-oss-120b";

const MIN_GROQ_INTERVAL_MS = 7000;
const MAX_RATE_LIMIT_RETRIES = 5;

console.log("[AI Chess] Groq key loaded:", Boolean(API_KEY));
console.log("[AI Chess] Render service:", process.env.RENDER_SERVICE_NAME);

let game = new Chess();
let gameStarted = false;
let gameId = 0;
let busy = false;
let lastGroqRequestAt = 0;

const mimeTypes = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8"
};

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitForGroqSlot(extraWaitMs = 0) {
    const elapsed = Date.now() - lastGroqRequestAt;

    const spacingWait = lastGroqRequestAt
        ? Math.max(0, MIN_GROQ_INTERVAL_MS - elapsed)
        : 0;

    const waitTime = Math.max(spacingWait, extraWaitMs);

    if (waitTime > 0) {
        console.log(`[AI Chess] Waiting ${Math.ceil(waitTime / 1000)} seconds before Groq request.`);
        await sleep(waitTime);
    }

    lastGroqRequestAt = Date.now();
}

function getRetryDelay(response, details) {
    const retryAfter = response.headers.get("retry-after");

    if (retryAfter) {
        const seconds = Number(retryAfter);

        if (Number.isFinite(seconds) && seconds >= 0) {
            return seconds * 1000 + 500;
        }

        const date = Date.parse(retryAfter);

        if (!Number.isNaN(date)) {
            return Math.max(1000, date - Date.now() + 500);
        }
    }

    const reset = response.headers.get("x-ratelimit-reset-tokens");

    if (reset) {
        const match = reset.match(/([\d.]+)\s*s/i);

        if (match) {
            return Number(match[1]) * 1000 + 500;
        }
    }

    const bodyMatch = details.match(
        /try again in\s+([\d.]+)\s*s/i
    );

    if (bodyMatch) {
        return Number(bodyMatch[1]) * 1000 + 500;
    }

    return MIN_GROQ_INTERVAL_MS;
}

function sendJson(res, code, data) {
    res.writeHead(code, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store"
    });

    res.end(JSON.stringify(data));
}

function getState(extra = {}) {
    const history = game.history({ verbose: true });
    const last = history[history.length - 1];

    const currentPlayer =
        game.turn() === "w" ? "White AI" : "Black AI";

    let status = "Not started";

    if (gameStarted && game.isCheckmate()) {
        status = `${game.turn() === "w" ? "Black AI" : "White AI"} wins by checkmate!`;
    } else if (gameStarted && game.isDraw()) {
        status = "Draw!";
    } else if (gameStarted && game.isCheck()) {
        status = `${currentPlayer} is in check!`;
    } else if (gameStarted) {
        status = `${currentPlayer} to move`;
    }

    return {
        fen: game.fen(),
        turn: game.turn(),
        turnName: currentPlayer,
        moveCount: history.length,
        gameStarted,
        gameOver: game.isGameOver(),
        status,
        lastMoveSAN: last ? last.san : null,
        lastPlayer: last
            ? (last.color === "w" ? "White AI" : "Black AI")
            : null,
        ...extra
    };
}

async function askAI(chess, player) {
    if (!API_KEY) {
        throw new Error("Missing GROQ_API_KEY. Add it in Render Environment.");
    }

    const legalMoves = chess.moves({ verbose: true });

    if (legalMoves.length === 0) {
        throw new Error("There are no legal moves.");
    }

    const moveList = legalMoves.map(move =>
        move.from + move.to + (move.promotion || "")
    );

    const personality = player === "White AI"
        ? "Play carefully and protect your pieces."
        : "Play actively and look for tactical opportunities.";

    let previousBadAnswer = "";

    for (let attempt = 0; attempt < 3; attempt++) {

        // A FEN position already contains the current board.
        // We don't need to send the entire move history.

        const prompt = `
Chess player: ${player}
Playing style: ${personality}

Board position (FEN):
${chess.fen()}

Legal moves:
${moveList.join(" ")}

${previousBadAnswer
    ? "Your previous answer was invalid. Choose a different legal move."
    : ""}

Choose ONE move from the legal moves above.

Return only its UCI notation, like e2e4.
No explanations. No JSON.
`;

        let result = null;
        let extraWaitMs = 0;

        // Retry rate-limit errors without stopping the game.
        for (
            let retry = 0;
            retry <= MAX_RATE_LIMIT_RETRIES;
            retry++
        ) {
            await waitForGroqSlot(extraWaitMs);
            extraWaitMs = 0;

            const response = await fetch(
                "https://api.groq.com/openai/v1/chat/completions",
                {
                    method: "POST",
                    headers: {
                        "Authorization": `Bearer ${API_KEY}`,
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        model: MODEL,
                        messages: [
                            {
                                role: "user",
                                content: prompt
                            }
                        ],
                        max_completion_tokens: 256,
                        reasoning_effort: "low",
                        include_reasoning: false,
                        temperature: 0.3
                    }),
                    signal: AbortSignal.timeout(30000)
                }
            );

            if (response.status === 429) {
                const details = await response.text();

                const delay = getRetryDelay(response, details);

                console.log(
                    `[AI Chess] Groq rate limit. Retry ${retry + 1}/${MAX_RATE_LIMIT_RETRIES}.`
                );

                if (retry === MAX_RATE_LIMIT_RETRIES) {
                    throw new Error(
                        `Groq is still rate-limited after ${MAX_RATE_LIMIT_RETRIES} retries. Please try again shortly.`
                    );
                }

                extraWaitMs = delay;
                continue;
            }

            if (!response.ok) {
                const details = await response.text();

                throw new Error(
                    `Groq error ${response.status}: ${details.slice(0, 300)}`
                );
            }

            result = await response.json();
            break;
        }

        if (!result) {
            throw new Error("Groq did not return a response.");
        }

        const answer = result.choices?.[0]?.message?.content;

        if (typeof answer !== "string" || !answer.trim()) {
            previousBadAnswer = "Empty AI response.";
            continue;
        }

        const candidates =
            answer.toLowerCase().match(/[a-h][1-8][a-h][1-8][qrbn]?/g) || [];

        const chosenMove = candidates.find(move =>
            moveList.includes(move)
        );

        if (chosenMove) {
            const selected = legalMoves.find(move => {
                const uci =
                    move.from + move.to + (move.promotion || "");

                return uci === chosenMove;
            });

            if (selected) {
                return {
                    move: {
                        from: selected.from,
                        to: selected.to,
                        ...(selected.promotion
                            ? { promotion: selected.promotion }
                            : {})
                    },
                    usedFallback: false
                };
            }
        }

        previousBadAnswer = answer.slice(0, 150);
    }

    // Backup if the AI repeatedly returns invalid moves.
    console.log(`[AI Chess] ${player} used a backup move.`);

    const backup = legalMoves[
        Math.floor(Math.random() * legalMoves.length)
    ];

    return {
        move: {
            from: backup.from,
            to: backup.to,
            ...(backup.promotion
                ? { promotion: backup.promotion }
                : {})
        },
        usedFallback: true
    };
}

async function handleApi(req, res, route) {
    if (route === "/api/state" && req.method === "GET") {
        return sendJson(res, 200, getState());
    }

    if (req.method !== "POST") {
        return sendJson(res, 405, {
            error: "Use POST for this action."
        });
    }

    if (route === "/api/start") {
        if (!API_KEY) {
            return sendJson(res, 503, {
                error: "Add GROQ_API_KEY in Render Environment first."
            });
        }

        gameId++;
        game = new Chess();
        gameStarted = true;
        busy = false;

        return sendJson(res, 200, getState());
    }

    if (route === "/api/reset") {
        gameId++;
        game = new Chess();
        gameStarted = false;
        busy = false;

        return sendJson(res, 200, getState());
    }

    if (route === "/api/step") {
        if (!gameStarted) {
            return sendJson(res, 400, {
                error: "Press PLAY first."
            });
        }

        if (game.isGameOver()) {
            return sendJson(res, 200, getState());
        }

        if (busy) {
            return sendJson(res, 409, {
                error: "An AI is already thinking."
            });
        }

        const thisGameId = gameId;
        const currentGame = game;

        const player = currentGame.turn() === "w"
            ? "White AI"
            : "Black AI";

        busy = true;

        try {
            const choice = await askAI(currentGame, player);

            if (thisGameId !== gameId) {
                return sendJson(res, 409, {
                    error: "The game was reset."
                });
            }

            const played = currentGame.move(choice.move);

            return sendJson(res, 200, getState({
                movedBy: player,
                playedMoveSAN: played.san,
                usedFallback: choice.usedFallback
            }));

        } catch (error) {
            console.error("AI error:", error.message);

            return sendJson(res, 502, {
                error: error.message
            });

        } finally {
            if (thisGameId === gameId) {
                busy = false;
            }
        }
    }

    return sendJson(res, 404, {
        error: "API route not found."
    });
}

const server = http.createServer(async (req, res) => {
    let pathname;

    try {
        pathname = decodeURIComponent(
            new URL(req.url, "http://localhost").pathname
        );
    } catch {
        res.writeHead(400);
        return res.end("Bad request");
    }

    if (pathname.startsWith("/api/")) {
        return handleApi(req, res, pathname);
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405);
        return res.end("Method not allowed");
    }

    const relative = pathname === "/"
        ? "index.html"
        : pathname.replace(/^\/+/, "");

    const allowedFiles = new Set([
        "index.html",
        "style.css",
        "script.js"
    ]);

    if (!allowedFiles.has(relative)) {
        res.writeHead(404);
        return res.end("File not found");
    }

    const filePath = path.join(__dirname, relative);

    fs.readFile(filePath, (error, data) => {
        if (error) {
            res.writeHead(404);
            return res.end("File not found");
        }

        res.writeHead(200, {
            "Content-Type":
                mimeTypes[path.extname(filePath)] ||
                "application/octet-stream",
            "Cache-Control": "no-cache"
        });

        if (req.method === "HEAD") {
            return res.end();
        }

        res.end(data);
    });
});

server.listen(PORT, "0.0.0.0", () => {
    console.log(`AI Chess running on port ${PORT}`);
});
