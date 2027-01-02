package app.offlinepress

import androidx.sqlite.SQLiteConnection
import androidx.sqlite.SQLiteStatement
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import androidx.sqlite.execSQL
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import okio.FileSystem
import okio.Path

/** What is kept on the device: articles in a database, pictures and episodes as files. */
class Store(private val dir: Path) {
    private val fs = FileSystem.SYSTEM
    private val db: SQLiteConnection
    private val lock = Mutex()
    /** Goes up whenever the articles change: the screens read them again. */
    val changes = MutableStateFlow(0)

    init {
        fs.createDirectories(dir / "img"); fs.createDirectories(dir / "media")
        db = BundledSQLiteDriver().open((dir / "offlinepress.db").toString())
        db.execSQL("PRAGMA journal_mode = WAL")
        db.execSQL("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        // `row`: the article without its text, so that lists don't read every text.
        db.execSQL("""CREATE TABLE IF NOT EXISTS articles (
            id TEXT PRIMARY KEY, site TEXT NOT NULL, published INTEGER NOT NULL, fetched INTEGER NOT NULL,
            row TEXT NOT NULL, content TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0, starred INTEGER NOT NULL DEFAULT 0,
            finished INTEGER NOT NULL DEFAULT 0, file_deleted INTEGER NOT NULL DEFAULT 0, position REAL NOT NULL DEFAULT 0,
            pictures INTEGER NOT NULL DEFAULT 0)""") // pictures: 1 once a sync brought them
        if (query("SELECT 1 FROM pragma_table_info('articles') WHERE name = 'picked'") { 1 }.isEmpty()) db.execSQL("ALTER TABLE articles ADD COLUMN picked INTEGER NOT NULL DEFAULT 0")
        if (query("SELECT 1 FROM pragma_table_info('articles') WHERE name = 'whole'") { 1 }.isEmpty()) { db.execSQL("ALTER TABLE articles ADD COLUMN whole INTEGER NOT NULL DEFAULT 0"); db.execSQL("ALTER TABLE articles ADD COLUMN whole_tried INTEGER NOT NULL DEFAULT 0") }
        db.execSQL("CREATE INDEX IF NOT EXISTS articles_published ON articles (published DESC)")
    }

    private suspend fun <T> use(block: () -> T): T = withContext(Dispatchers.IO) { lock.withLock { block() } }
    private fun <T> query(sql: String, vararg args: Any?, row: (SQLiteStatement) -> T): List<T> = db.prepare(sql).let { s ->
        try { s.bindAll(args); buildList { while (s.step()) add(row(s)) } } finally { s.close() }
    }
    private fun run(sql: String, vararg args: Any?) = db.prepare(sql).let { s -> try { s.bindAll(args); s.step(); Unit } finally { s.close() } }
    private fun SQLiteStatement.bindAll(args: Array<out Any?>) = args.forEachIndexed { i, a ->
        when (a) {
            null -> bindNull(i + 1); is String -> bindText(i + 1, a); is Long -> bindLong(i + 1, a); is Int -> bindLong(i + 1, a.toLong())
            is Boolean -> bindLong(i + 1, if (a) 1 else 0); is Double -> bindDouble(i + 1, a); else -> error("can't store $a")
        }
    }
    private fun <T> transaction(block: () -> T): T {
        db.execSQL("BEGIN IMMEDIATE")
        try { val r = block(); db.execSQL("COMMIT"); return r } catch (e: Throwable) { db.execSQL("ROLLBACK"); throw e }
    }
    private suspend fun <T> change(block: () -> T): T = use { transaction(block) }.also { changes.value++ }

    /** A change the screens show already. */
    private suspend fun <T> quiet(block: () -> T): T = use { transaction(block) }

    /* ---- small things ---- */

    suspend fun meta(key: String): String? = use { query("SELECT value FROM meta WHERE key = ?", key) { it.getText(0) }.firstOrNull() }
    suspend fun setMeta(key: String, value: String?) = use {
        if (value == null) run("DELETE FROM meta WHERE key = ?", key)
        else run("INSERT INTO meta VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", key, value)
    }
    suspend fun list(key: String): List<String> = meta(key)?.let { runCatching { json.decodeFromString<List<String>>(it) }.getOrNull() } ?: emptyList()
    suspend fun setList(key: String, list: List<String>) = setMeta(key, if (list.isEmpty()) null else json.encodeToString(list))
    /** What others gave a 👍 lately, as the server last said. */
    suspend fun recommended(): List<Recommended> = meta("recommended")?.let { runCatching { json.decodeFromString<List<Recommended>>(it) }.getOrNull() } ?: emptyList()
    suspend fun settings(): Settings = meta("settings")?.let { runCatching { json.decodeFromString<Settings>(it) }.getOrNull() } ?: Settings()
    suspend fun saveSettings(s: Settings) = setMeta("settings", json.encodeToString(s))
    suspend fun catalog(): List<Site> = meta("catalog")?.let { runCatching { json.decodeFromString<List<Site>>(it) }.getOrNull() } ?: emptyList()
    suspend fun saveCatalog(list: List<Site>) = setMeta("catalog", json.encodeToString(list))
    /** A random id, so that the server can count devices and give each its turn. It says nothing else. */
    suspend fun deviceId(): String = meta("device") ?: newId().also { setMeta("device", it) }

    /* ---- articles ---- */

    private val columns = "row, read, starred, finished, file_deleted, position, picked, whole, whole_tried"
    private fun item(s: SQLiteStatement) = Item(json.decodeFromString(s.getText(0)), s.getLong(1) == 1L, s.getLong(2) == 1L, s.getLong(3) == 1L, s.getLong(4) == 1L, s.getDouble(5), s.getLong(6) == 1L, s.getLong(7) == 1L, s.getLong(8))

    /** All of them, newest first, without their texts. */
    suspend fun items(): List<Item> = use { query("SELECT $columns FROM articles ORDER BY published DESC, id") { item(it) } }
    /** One, with its text. */
    suspend fun item(id: String): Item? = use {
        query("SELECT $columns, content FROM articles WHERE id = ?", id) { s -> item(s).let { it.copy(article = it.article.copy(content = s.getText(9))) } }.firstOrNull()
    }
    /** Those of [list] that weren't here. A text or picture the server corrected replaces ours; what was read or starred stays. */
    suspend fun add(list: List<Article>, /** New ones among these come as read, or starred. */ read: Set<String> = emptySet(), starred: Set<String> = emptySet(), /** New episodes wait to be asked for. */ noFiles: Boolean = false): List<Article> = change {
        list.filter { a ->
            weights -= a.id
            val old = query("SELECT row, content FROM articles WHERE id = ?", a.id) { it.getText(0) to it.getText(1) }.firstOrNull()
            val row = json.encodeToString(a.copy(content = null)); val content = a.content ?: ""
            if (old == null) run("INSERT INTO articles (id, site, published, fetched, row, content, read, starred, file_deleted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", a.id, a.siteId, a.publishedAt, a.fetchedAt, row, content, a.id in read, a.id in starred, noFiles && a.media != null)
            else if (old.second != content || old.first != row) run("UPDATE articles SET row = ?, content = ?, pictures = 0 WHERE id = ?", row, content, a.id)
            old == null
        }
    }
    /** An episode chosen from its show's list. True when it wasn't here. */
    suspend fun addPicked(a: Article): Boolean = add(listOf(a)).isNotEmpty().also { change { run("UPDATE articles SET picked = 1, finished = 0, file_deleted = 0 WHERE id = ?", a.id) } }
    /** A limited-access article, whole now. */
    suspend fun setWhole(a: Article) { add(listOf(a)); change { run("UPDATE articles SET whole = 1, whole_tried = ? WHERE id = ?", now(), a.id) } }
    /** Tried, and only its start can be had. */
    suspend fun setWholeTried(id: String, at: Long = now()) = change { run("UPDATE articles SET whole_tried = ? WHERE id = ?", at, id) }
    /** [field]: "read" or "starred". */
    suspend fun mark(field: String, ids: Collection<String>, on: Boolean) = quiet { ids.forEach { run("UPDATE articles SET $field = ? WHERE id = ?", on, it) } }
    suspend fun setRead(ids: Collection<String>, read: Boolean) = mark("read", ids, read)
    suspend fun setStarred(id: String, starred: Boolean) = mark("starred", listOf(id), starred)
    /** Where it stopped playing. Quiet: the lists don't show it. */
    suspend fun setPosition(id: String, position: Double, finished: Boolean) = use {
        run("UPDATE articles SET position = ?, finished = max(finished, ?) WHERE id = ?", position, finished, id)
    }
    suspend fun setFileDeleted(id: String, deleted: Boolean) = change { run("UPDATE articles SET file_deleted = ?, finished = CASE WHEN ? THEN finished ELSE 0 END WHERE id = ?", deleted, deleted, id) }

    /** Articles whose pictures no sync has brought yet, with their texts. */
    suspend fun withoutPictures(): List<Article> = use {
        query("SELECT row, content FROM articles WHERE pictures = 0 ORDER BY published DESC") { s -> json.decodeFromString<Article>(s.getText(0)).copy(content = s.getText(1)) }
    }
    suspend fun picturesDone(ids: List<String>) = use { transaction { ids.forEach { run("UPDATE articles SET pictures = 1 WHERE id = ?", it) } } }

    suspend fun delete(ids: Collection<String>) { if (ids.isNotEmpty()) change { ids.forEach { run("DELETE FROM articles WHERE id = ?", it); weights -= it } } }

    /** The last sync where every source answered. Before this was kept: the last one. */
    suspend fun goodSync(): Long? = (meta("goodSync") ?: meta("lastSync"))?.toLong()?.takeIf { it > 0 }

    /** Everything downloaded; settings, the server and the account stay. */
    suspend fun clear() {
        change { weights.clear(); run("DELETE FROM articles"); run("DELETE FROM meta WHERE key LIKE 'cursor:%' OR key IN ('lastSync', 'goodSync', 'picks')") }
        use { for (d in listOf("img", "media")) { fs.deleteRecursively(dir / d); fs.createDirectories(dir / d) } }
        sizing.withLock { pictures = emptyMap() }
    }

    /* ---- files: "img/<hash>", "media/<file>" and "logo/<id>.webp?v=…" ---- */

    fun file(path: String): Path = path.substringBefore('?').let { dir / it.substringBefore('/') / it.substringAfterLast('/') }
    fun has(path: String) = fs.exists(file(path))
    fun deleteFile(path: String) = fs.delete(file(path))
    suspend fun bytesUsed(): Long = sizes().values.sum()

    /** The size of every file here. A picture's never changes: asked for once. */
    private suspend fun sizes(): Map<String, Long> = withContext(Dispatchers.IO) { sizing.withLock {
        val now = fs.list(dir / "img").associate { f -> f.name to (pictures[f.name] ?: fs.metadataOrNull(f)?.size ?: 0) }
        pictures = now
        now + fs.list(dir / "media").associate { it.name to (fs.metadataOrNull(it)?.size ?: 0) }
    } }
    private val sizing = Mutex()
    private var pictures: Map<String, Long> = emptyMap()

    /** What an article takes: its text, and which files are its own. Remembered until it changes. */
    private class Weight(val site: String, val text: Long, val files: List<String>)
    private val weights = HashMap<String, Weight>()
    private fun notWeighed() = query("SELECT id FROM articles") { it.getText(0) }.filter { it !in weights }
    private fun weigh(ids: List<String>) = ids.chunked(200).forEach { some ->
        query("""SELECT id, site, length(CAST(row AS BLOB)) + length(CAST(content AS BLOB)), json_extract(row, '$.image'), json_extract(row, '$.media.url'), CASE WHEN instr(content, 'img/') THEN content END
            FROM articles WHERE id IN (${some.joinToString(",") { "?" }})""", *some.toTypedArray()) { s ->
            val text = { i: Int -> if (s.isNull(i)) null else s.getText(i) }
            val files = listOfNotNull(text(3), text(4)) + (text(5)?.let { t -> IMG.findAll(t).map { it.groupValues[1] }.toList() } ?: emptyList())
            weights[s.getText(0)] = Weight(s.getText(1), s.getLong(2), files.map { file(it).name }.distinct())
        }
    }
    /** Runs [block] with the weight of every article known. They are read a few at a time first, so that opening one isn't kept waiting. */
    private suspend fun <T> weighed(block: () -> T): T {
        for (some in use { notWeighed() }.chunked(200)) use { weigh(some) }
        return use { weigh(notWeighed()) /* those that came meanwhile */; block() }
    }

    /** What each source takes here: its texts, pictures and files. */
    suspend fun bytesOfSites(): Map<String, Long> {
        val sizes = sizes()
        return weighed {
            val bytes = HashMap<String, Long>(); val counted = HashSet<Pair<String, String>>()
            for (w in weights.values) bytes[w.site] = (bytes[w.site] ?: 0) + w.text + w.files.sumOf { if (counted.add(w.site to it)) sizes[it] ?: 0 else 0 }
            bytes
        }
    }

    /** Delete the files no stored article uses. */
    suspend fun collectGarbage() {
        val gone = weighed {
            val used = weights.values.flatMapTo(HashSet()) { it.files }
            listOf("img", "media").flatMap { fs.list(dir / it) }.filter { f ->
                // "<file>.<quality>.part": a download to go on with, while its episode is here.
                val name = if (f.name.endsWith(".part")) f.name.removeSuffix(".part").substringBeforeLast('.') else f.name
                (name !in used).also { if (it) fs.delete(f, mustExist = false) }
            }
        }
        if (gone.isNotEmpty()) sizing.withLock { pictures = pictures - gone.mapTo(HashSet()) { it.name } }
    }
}

private val IMG = Regex("""<img[^>]+src="/?(img/[a-f0-9]+)"""")
/** Every picture of an article: the main one and those in its text. */
fun picturesOf(a: Article): List<String> = (listOfNotNull(a.image) + IMG.findAll(a.content ?: "").map { it.groupValues[1] }).distinct()
