const http = require("http");
const fs = require("fs");
const path = require("path");
const { Chess } = require("chess.js");

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.GROQ_API_KEY;

console.log(
    "[AI Chess] Groq key loaded:",
    Boolean(API_KEY)
);

console.log(
    "[AI Chess] Render service:",
    process.env.RENDER_SERVICE_NAME
);

const MODEL = process.env.GROQ_MODEL || "openai/gpt-oss-120b";

let game = new Chess();
let gameStarted = false;
let gameId = 0;
let busy = false;

const mimeTypes = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8"
};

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
    const over = game.isGameOver();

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
        gameOver: over,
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

    const moveList = legalMoves.map(move =>
        move.from + move.to + (move.promotion || "")
    );

    const personality = player === "White AI"
        ? "Play careful chess. Develop your pieces, control the center, protect your king, and notice threats."
        : "Play active, tactical chess. Look for useful checks, captures, threats, and ways to protect your pieces.";

    let previousBadAnswer = "";

    for (let attempt = 0; attempt < 3; attempt++) {
        const prompt = `
You are playing a game of chess.

Your player: ${player}

Your playing style: ${personality}

Current board (FEN):
${chess.fen()}

Previous moves:
${chess.history().slice(-24).join(" ") || "None"}

These are ALL the legal moves you may choose:
${moveList.join(", ")}

${previousBadAnswer
    ? "Your previous answer was invalid: " + previousBadAnswer
    : ""}

Choose exactly ONE move from the legal moves list.

Return JSON only:
{"move":"e2e4"}

Do not explain your answer.
`;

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
                            role: "system",
                            content: "You are a chess-playing AI. Follow the legal move list exactly."
                        },
                        {
                            role: "user",
                            content: prompt
                        }
                    ],
                    response_format: {
                        type: "json_schema",
                        json_schema: {
                            name: "chess_move",
                            strict: true,
                            schema: {
                                type: "object",
                                properties: {
                                    move: {
                                        type: "string"
                                    }
                                },
                                required: ["move"],
                                additionalProperties: false
                            }
                        }
                    },
                    max_completion_tokens: 500,
                    reasoning_effort: "low",
                    temperature: 0.4
                }),
                signal: AbortSignal.timeout(30000)
            }
        );

        if (!response.ok) {
            const details = await response.text();
            throw new Error(
                `Groq error ${response.status}: ${details.slice(0, 300)}`
            );
        }

        const result = await response.json();
        const answer = result.choices?.[0]?.message?.content;

        if (typeof answer !== "string") {
            throw new Error("The AI returned an empty answer.");
        }

        let chosenMove = "";

        try {
            const match = answer.match(/\{[\s\S]*\}/);

            if (match) {
                const parsed = JSON.parse(match[0]);
                chosenMove = String(parsed.move || "").trim().toLowerCase();
            }
        } catch {
            chosenMove = "";
        }

        const selected = legalMoves.find(move => {
            const uci = move.from + move.to + (move.promotion || "");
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

        previousBadAnswer = answer.slice(0, 180);
    }

    // Backup: choose a random legal move if the AI
    // repeatedly fails to select one.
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
