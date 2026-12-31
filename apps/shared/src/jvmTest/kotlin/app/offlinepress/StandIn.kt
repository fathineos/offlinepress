package app.offlinepress

import com.sun.net.httpserver.HttpServer
import java.net.*

/**
 * The test server, with some answers of our own: what it can't do, as it reads nothing from outside and
 * sends no email. [answer] gets the path and what was sent; null: the server's own answer.
 */
fun standIn(answer: (path: String, sent: String) -> String?): HttpServer {
    val real = System.getenv("OP_TEST_SERVER").trimEnd('/')
    return HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        executor = java.util.concurrent.Executors.newCachedThreadPool()
        createContext("/") { x ->
            val got = x.requestBody.readBytes()
            val (status, type, body) = answer(x.requestURI.path, got.decodeToString())?.let { Triple(200, "application/json", it.toByteArray()) } ?: run {
                val u = URI(real + x.requestURI).toURL().openConnection() as HttpURLConnection
                u.requestMethod = x.requestMethod
                for (h in listOf("Content-Type", "Cookie", "x-op-device")) x.requestHeaders.getFirst(h)?.let { u.setRequestProperty(h, it) }
                if (got.isNotEmpty()) { u.doOutput = true; u.outputStream.use { it.write(got) } }
                val back = (if (u.responseCode < 400) u.inputStream else u.errorStream)?.readBytes() ?: ByteArray(0)
                u.headerFields.filterKeys { it.equals("set-cookie", true) }.values.flatten().forEach { x.responseHeaders.add("Set-Cookie", it) }
                Triple(u.responseCode, u.contentType, back)
            }
            type?.let { x.responseHeaders.add("Content-Type", it) }
            x.sendResponseHeaders(status, if (body.isEmpty()) -1 else body.size.toLong()); x.responseBody.use { if (body.isNotEmpty()) it.write(body) }
        }
        start()
    }
}
val HttpServer.url get() = "http://127.0.0.1:${address.port}"
