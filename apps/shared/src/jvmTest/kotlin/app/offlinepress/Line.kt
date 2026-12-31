package app.offlinepress

import java.io.Closeable
import java.net.*
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread

/** The line between the app and the server: real connections, which can be slowed, broken, gone or silent. */
class Line(server: String) : Closeable {
    private val to = URI(server)
    private val door = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    private val open = CopyOnWriteArrayList<Socket>()
    val address = "http://127.0.0.1:${door.localPort}/"
    @Volatile var up = true; private set
    /** Bytes a second on each connection, 0: as fast as it goes. */
    @Volatile var speed = 0
    /** Connected, and nothing comes. */
    @Volatile var silent = false
    /** What was asked for, with where from: "GET /media/x.m4a from 1000". */
    val asked = CopyOnWriteArrayList<String>()
    val brought = AtomicLong()
    @Volatile var whenAsked: (String) -> Unit = {}

    init {
        thread(isDaemon = true) {
            while (true) {
                val here = try { door.accept() } catch (_: Exception) { break }
                if (!up) { here.close(); continue }
                val there = try { Socket(to.host, to.port) } catch (_: Exception) { here.close(); continue }
                open += here; open += there
                pass(here, there) { b, n ->
                    val text = String(b, 0, n, Charsets.ISO_8859_1)
                    Regex("^(GET|POST|DELETE) (\\S+) HTTP", RegexOption.MULTILINE).find(text)?.let { m ->
                        val what = m.groupValues[1] + " " + m.groupValues[2] + (Regex("(?i)range: bytes=(\\d+)").find(text)?.let { " from " + it.groupValues[1] } ?: "")
                        asked += what; whenAsked(what)
                    }
                }
                pass(there, here) { _, n -> brought.addAndGet(n.toLong()) }
            }
        }
    }
    private fun pass(from: Socket, to: Socket, seen: (ByteArray, Int) -> Unit) = thread(isDaemon = true) {
        val b = ByteArray(8192)
        try {
            val i = from.getInputStream(); val o = to.getOutputStream()
            while (true) {
                val n = i.read(b); if (n < 0) break
                seen(b, n)
                while (silent) Thread.sleep(20)
                o.write(b, 0, n); o.flush()
                if (speed > 0) Thread.sleep(n * 1000L / speed)
            }
        } catch (_: Exception) { }
        from.close(); to.close(); open -= from; open -= to
    }
    /** Every connection breaks; new ones work: the phone went from one network to another. */
    fun drop() { for (s in open) runCatching { s.setSoLinger(true, 0); s.close() }; open.clear() }
    /** No connection until [restore]. */
    fun cut() { up = false; drop() }
    fun restore() { up = true }
    override fun close() { silent = false; door.close(); drop() }
}
