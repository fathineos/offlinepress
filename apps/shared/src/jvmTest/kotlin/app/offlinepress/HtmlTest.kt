package app.offlinepress

import kotlin.test.*

class HtmlTest {
    @Test fun textAndStyles() {
        val p = blocksOf("<p>One <b>bold</b>\n and <a href=\"https://a.example/x\">a <i>link</i></a>.</p>").single() as Block.Paragraph
        assertEquals("One bold and a link.", p.text.text)
        assertEquals(setOf("bold" to Style.BOLD, "link" to Style.ITALIC, "a link" to Style.LINK), p.text.spans.map { p.text.text.substring(it.from, it.to) to it.style }.toSet())
    }
    @Test fun blocksInsideInlineTags() {
        val b = blocksOf("before<div><a href='https://a.example'><img src='img/abc1'></a>after</div><hr><blockquote><p>said</p></blockquote>")
        assertEquals(listOf("before", "img/abc1", "after", "-", "said"), b.map { when (it) { is Block.Paragraph -> it.text.text; is Block.Picture -> it.path; else -> "-" } })
        assertTrue((b.last() as Block.Paragraph).quote)
    }
    @Test fun lists() {
        val b = blocksOf("<ol><li>one</li><li><p>two</p><ul><li>inner</li></ul></li></ol>").map { it as Block.Bullet }
        assertEquals(listOf(Triple("1.", "one", 1), Triple("2.", "two", 1), Triple("•", "inner", 2)), b.map { Triple(it.mark, it.text.text, it.depth) })
    }
    @Test fun unsafeLinksAndPictures() {
        assertEquals(emptyList(), (blocksOf("<p><a href='javascript:x()'>x</a></p>").single() as Block.Paragraph).text.spans)
        assertEquals(emptyList(), blocksOf("<img src='https://elsewhere.example/a.png'>"), "pictures only through our server")
    }
    @Test fun texts() {
        assertEquals("1:02:03", clock(3723.0)); assertEquals("0:07", clock(7.0)); assertEquals("1.5 MB", mb(1572864))
        assertEquals("ΣΗΜΕΡΑ", capitals("Σήμερα")); assertEquals("eidiseis", latin("Ειδήσεις"))
    }
}
