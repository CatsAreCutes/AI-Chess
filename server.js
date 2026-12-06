const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;

const mimeTypes = {
    ".html": "text/html",
    ".css": "text/css",
    ".js": "application/javascript",
    ".json": "application/json"
};

const server = http.createServer((req, res) => {
    let requestedPath = decodeURIComponent(
        req.url.split("?")[0]
    );

    if (requestedPath === "/") {
        requestedPath = "/index.html";
    }

    const filePath = path.join(
        __dirname,
        requestedPath.replace(/^\/+/, "")
    );

    if (!filePath.startsWith(__dirname + path.sep)) {
        res.writeHead(403);
        return res.end("Forbidden");
    }

    fs.readFile(filePath, (error, data) => {
        if (error) {
            res.writeHead(404);
            return res.end("File not found");
        }

        const extension = path.extname(filePath);

        res.writeHead(200, {
            "Content-Type": mimeTypes[extension] || "application/octet-stream"
        });

        res.end(data);
    });
});

server.listen(PORT, "0.0.0.0", () => {
    console.log(`AI Chess is running on port ${PORT}`);
});
