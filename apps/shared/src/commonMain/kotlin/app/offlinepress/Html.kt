package app.offlinepress

import com.fleeksoft.ksoup.Ksoup
import com.fleeksoft.ksoup.nodes.Element
import com.fleeksoft.ksoup.nodes.Node
import com.fleeksoft.ksoup.nodes.TextNode

/** Text with its styles: ranges of [text] that are bold, italic, code or a link. */
data class Rich(val text: String, val spans: List<Span> = emptyList())
data class Span(val from: Int, val to: Int, val style: Style, val href: String? = null)
enum class Style { BOLD, ITALIC, CODE, LINK }

/** A piece of an article, drawn one under the other. */
sealed interface Block {
    data class Paragraph(val text: Rich, val quote: Boolean = false) : Block
    data class Heading(val text: Rich, val level: Int) : Block
    data class Bullet(val text: Rich, val mark: String, val depth: Int) : Block
    data class Picture(val path: String, val alt: String?) : Block
    data class Caption(val text: Rich) : Block
    data class Code(val text: String) : Block
    data class Row(val cells: List<Rich>, val head: Boolean) : Block
    data object Rule : Block
}

private val BLOCKS = setOf("p", "div", "section", "article", "main", "header", "footer", "aside", "nav", "figure", "figcaption", "blockquote", "ul", "ol", "li", "pre", "hr", "img", "picture",
    "table", "h1", "h2", "h3", "h4", "h5", "h6", "dl", "dt", "dd", "details", "summary", "address")

/** An article's HTML (already cleaned by the server) as blocks. */
fun blocksOf(html: String): List<Block> {
    val out = ArrayList<Block>()
    Reader(out).children(Ksoup.parseBodyFragment(html).body(), Around())
    return out
}

private data class Around(val quote: Boolean = false, val depth: Int = 0, val mark: String? = null, val caption: Boolean = false, val heading: Int = 0)

private class Reader(private val out: MutableList<Block>) {
    /** Runs of text and inline tags become a paragraph; the blocks between them are read on their own. */
    fun children(e: Element, at: Around) {
        val run = ArrayList<Node>()
        var mark = at.mark
        fun flush() {
            val r = rich(run); run.clear()
            if (r.text.isEmpty()) return
            out += when {
                at.heading > 0 -> Block.Heading(r, at.heading)
                at.caption -> Block.Caption(r)
                at.depth > 0 -> Block.Bullet(r, mark ?: "", at.depth).also { mark = "" }
                else -> Block.Paragraph(r, at.quote)
            }
        }
        for (n in e.childNodes()) {
            if (n is Element && holdsBlock(n)) { flush(); block(n, at.copy(mark = mark)); if (at.depth > 0) mark = "" } else run += n
        }
        flush()
    }

    private fun holdsBlock(e: Element): Boolean = e.tagName().lowercase() in BLOCKS || e.children().any { holdsBlock(it) }

    private fun block(e: Element, at: Around) {
        when (val tag = e.tagName().lowercase()) {
            "img" -> e.attr("src").trimStart('/').takeIf { it.startsWith("img/") }?.let { out += Block.Picture(it.substringBefore('?'), e.attr("alt").ifBlank { null }) }
            "hr" -> out += Block.Rule
            "pre" -> out += Block.Code(e.wholeText().trim('\n'))
            "blockquote" -> children(e, at.copy(quote = true))
            "figcaption" -> children(e, at.copy(caption = true))
            "h1", "h2", "h3", "h4", "h5", "h6" -> children(e, at.copy(heading = tag[1].digitToInt()))
            "ul", "ol" -> e.children().forEachIndexed { i, li -> children(li, Around(depth = at.depth + 1, mark = if (tag == "ol") "${i + 1}." else "•")) }
            "table" -> for (tr in e.select("tr")) {
                val cells = tr.children()
                out += Block.Row(cells.map { rich(listOf(it)) }, cells.isNotEmpty() && cells.all { it.tagName() == "th" })
                tr.select("img").forEach { block(it, at) }
            }
            else -> children(e, at)
        }
    }

    private fun rich(nodes: List<Node>): Rich {
        val sb = StringBuilder(); val spans = ArrayList<Span>()
        fun walk(n: Node) {
            when (n) {
                is TextNode -> for (c in n.getWholeText()) {
                    // Spaces and new lines in HTML are one space.
                    if (c.isWhitespace() && c != '\u00a0') { if (sb.isNotEmpty() && !sb.last().isWhitespace()) sb.append(' ') } else sb.append(c)
                }
                is Element -> {
                    val tag = n.tagName().lowercase()
                    if (tag == "br") { while (sb.isNotEmpty() && sb.last() == ' ') sb.deleteAt(sb.length - 1); if (sb.isNotEmpty()) sb.append('\n'); return }
                    val from = sb.length
                    n.childNodes().forEach(::walk)
                    val style = when (tag) { "b", "strong" -> Style.BOLD; "i", "em", "cite" -> Style.ITALIC; "code", "kbd", "samp" -> Style.CODE; "a" -> Style.LINK; else -> null }
                    val href = n.attr("href")
                    if (style != null && sb.length > from && (style != Style.LINK || href.startsWith("http") || href.startsWith("mailto:"))) spans += Span(from, sb.length, style, href.ifEmpty { null })
                }
                else -> {}
            }
        }
        nodes.forEach(::walk)
        val text = sb.toString().trimEnd()
        return Rich(text, spans.mapNotNull { s -> s.copy(to = minOf(s.to, text.length)).takeIf { it.to > it.from } })
    }
}
