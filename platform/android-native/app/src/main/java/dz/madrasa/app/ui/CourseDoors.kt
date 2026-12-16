package dz.madrasa.app.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Checklist
import androidx.compose.material.icons.filled.EditNote
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Forum
import androidx.compose.material.icons.filled.PlayCircle
import androidx.compose.material.icons.filled.SportsEsports
import androidx.compose.material.icons.filled.TrackChanges
import androidx.compose.material.icons.filled.Videocam
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dz.madrasa.app.ApiException
import dz.madrasa.app.T
import dz.madrasa.app.Tf
import dz.madrasa.app.int
import dz.madrasa.app.obj
import dz.madrasa.app.objs
import dz.madrasa.app.str
import dz.madrasa.app.text
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject

// أبواب الدورة (كما في صفحة الدورة في المنصة server/lib/course-doors.ts وتطبيق الآيفون Build 18):
// باب الحصص المباشرة أولًا (الحصة القادمة، عدّ تنازلي، «انضمّ الآن» قبل الموعد بربع ساعة)،
// ثم أربع بطاقات: الحصص المسجلة، الملفات، تمارين QCM (مع تمارين بنك مدرسة تحت الدروس)، والمنتدى.
// لا شيء هنا يبيع: الدورة ملك التلميذ أصلًا.

private val LiveGold = Color(0xFFE6CF95)
private val LiveNavy = Color(0xFF0F2544)
private val LiveNavy2 = Color(0xFF1C3A63)
private val LiveBar = Color(0xFFC29B45)
private val LiveDot = Color(0xFFF04438)
private val Orange = Color(0xFFE07A1F)
private val ForumPurple = Color(0xFF5925DC)

enum class CourseDoor(val slug: String, val sections: Set<String>) {
    RECORDED("recorded", setOf("lessons", "videos")),
    FILES("files", setOf("files")),
    PRACTICE("practice", setOf("homework", "tests"));

    companion object {
        fun from(slug: String): CourseDoor = entries.firstOrNull { it.slug == slug } ?: RECORDED
    }
}

private val SECTION_KINDS = listOf("lessons", "videos", "homework", "tests", "files")

/** أقسام الدورة مدمجة: القسم المجهول يذهب إلى الملفات، وكل نوع مرة واحدة بالترتيب الثابت. */
fun courseSections(data: JsonObject?): List<Pair<String, List<JsonObject>>> {
    val merged = linkedMapOf<String, MutableList<JsonObject>>()
    for (s in data.objs("sections")) {
        val kind = s.str("id")?.takeIf { it in SECTION_KINDS } ?: "files"
        val items = s.objs("items")
        if (items.isNotEmpty()) merged.getOrPut(kind) { mutableListOf() }.addAll(items)
    }
    return SECTION_KINDS.mapNotNull { k -> merged[k]?.let { k to it.toList() } }
}

private fun sectionsFor(data: JsonObject?, door: CourseDoor) = courseSections(data).filter { it.first in door.sections }

private fun practiceCount(item: JsonObject): Int = (item.int("practiceCount") ?: 0).coerceAtLeast(0)

/** دروس مسجلة تحتها تمارين من بنك مدرسة، بترتيب الحصص. */
private fun practiceLessons(data: JsonObject?): List<JsonObject> =
    sectionsFor(data, CourseDoor.RECORDED).flatMap { it.second }.filter { practiceCount(it) > 0 }

/** عدد ما وراء الباب؛ «تمارين QCM» يعدّ أيضًا تمارين البنك تحت الدروس، كما في المنصة. */
fun doorCount(data: JsonObject?, door: CourseDoor): Int {
    val items = sectionsFor(data, door).sumOf { it.second.size }
    return if (door == CourseDoor.PRACTICE) items + practiceLessons(data).sumOf { practiceCount(it) } else items
}

/** «حصة واحدة، حصتان، 3 حصص، 11 حصة» كبطاقات المنصة. */
fun doorCountText(count: Int, door: CourseDoor): String {
    if (count <= 0) return T("doorNothingYet")
    val forms = when (door) {
        CourseDoor.RECORDED -> listOf("حصة واحدة", "حصتان", "حصص", "حصة")
        CourseDoor.FILES -> listOf("ملف واحد", "ملفان", "ملفات", "ملفًا")
        CourseDoor.PRACTICE -> listOf("تمرين واحد", "تمرينان", "تمارين", "تمرينًا")
    }
    return when (count) {
        1 -> forms[0]
        2 -> forms[1]
        else -> "$count " + if (count <= 10) forms[2] else forms[3]
    }
}

private fun doorTitle(door: CourseDoor) = when (door) {
    CourseDoor.RECORDED -> T("doorRecorded")
    CourseDoor.FILES -> T("doorFiles")
    CourseDoor.PRACTICE -> T("doorPractice")
}

private fun doorIcon(door: CourseDoor) = when (door) {
    CourseDoor.RECORDED -> Icons.Filled.PlayCircle
    CourseDoor.FILES -> Icons.Filled.Folder
    CourseDoor.PRACTICE -> Icons.Filled.Checklist
}

private fun doorTint(door: CourseDoor) = when (door) {
    CourseDoor.RECORDED -> Orange
    CourseDoor.FILES -> Brand.blue
    CourseDoor.PRACTICE -> Brand.success
}

// ── الحصة المباشرة ──

sealed class JoinState {
    data object Unavailable : JoinState()
    data class OpensAt(val at: Long) : JoinState()
    data object Open : JoinState()
    data object Closed : JoinState()
}

fun joinState(u: JsonObject, now: Long): JoinState {
    if (u.str("id").isNullOrBlank()) return JoinState.Unavailable
    val opens = parseIso(u.str("joinOpensAt")) ?: return JoinState.Unavailable
    val closes = parseIso(u.str("joinClosesAt")) ?: return JoinState.Unavailable
    return when {
        now < opens -> JoinState.OpensAt(opens)
        now > closes -> JoinState.Closed
        else -> JoinState.Open
    }
}

/** جارية الآن: بدأها الأستاذ، أو حلّ موعدها والنافذة مفتوحة. */
fun isLive(u: JsonObject, now: Long): Boolean {
    if (joinState(u, now) != JoinState.Open) return false
    if (u.str("status") == "LIVE") return true
    return parseIso(u.str("startsAt"))?.let { now >= it } ?: false
}

/** بطاقة باب الحصص: الجارية، وإلا أول حصة لم تُغلق نافذتها. */
fun nextLive(upcoming: List<JsonObject>, now: Long): JsonObject? {
    val open = upcoming.filter { joinState(it, now) != JoinState.Closed }
    return open.firstOrNull { isLive(it, now) } ?: open.firstOrNull()
}

/** صفحة الدورة بعد قبول الشروط: الرأس، باب الحصص المباشرة، ثم البطاقات. */
fun LazyListScope.courseDoorsPage(slug: String, data: JsonObject?, go: (String) -> Unit) {
    val course = data.obj("course")
    item {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(course.str("title") ?: "", fontFamily = ElMessiri, fontWeight = FontWeight.Bold, fontSize = 22.sp, lineHeight = 32.sp)
            val meta = listOfNotNull(course.text("teacherName"), course.text("season")).joinToString(" · ")
            if (meta.isNotEmpty()) Text(meta, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 13.sp)
            parseIso(course.str("accessEndsOn"))?.let {
                Text(Tf("accessEnds", formatDate(it, "d MMMM yyyy")), color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 12.sp)
            }
        }
    }
    item { LiveDoorCard(data.objs("upcoming")) }
    item {
        val groupId = course.text("groupId")
        val tiles = buildList<@Composable (Modifier) -> Unit> {
            CourseDoor.entries.forEach { door ->
                add { m ->
                    GradientTile(doorTitle(door), doorCountText(doorCount(data, door), door), doorIcon(door), listOf(doorTint(door)), m.testTag("door-${door.slug}")) {
                        go("door/" + enc(slug) + "/" + door.slug)
                    }
                }
            }
            if (groupId != null) add { m ->
                GradientTile(T("doorForum"), T("doorForumHint"), Icons.Filled.Forum, listOf(ForumPurple), m.testTag("door-forum")) {
                    go("classroom?group=" + enc(groupId))
                }
            }
        }
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            tiles.chunked(2).forEach { pair ->
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    pair.forEach { it(Modifier.weight(1f)) }
                    if (pair.size == 1) Spacer(Modifier.weight(1f))
                }
            }
        }
    }
    course.text("description")?.let { d -> item { Text(d, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 14.sp) } }
}

@Composable
private fun LiveDoorCard(upcoming: List<JsonObject>) {
    val app = LocalApp.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    var joining by remember { mutableStateOf(false) }
    var joinError by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(1000)
            now = System.currentTimeMillis()
        }
    }
    val next = nextLive(upcoming, now)
    val live = next?.let { isLive(it, now) } ?: false

    fun join(session: JsonObject) {
        val id = session.str("id") ?: return
        if (joining) return
        joining = true
        scope.launch {
            try {
                val reply = app.post("/api/v1/ios/live/" + enc(id) + "/join", buildJsonObject { })
                joinError = null
                val web = reply.str("url")?.takeIf { it.startsWith("https://") }
                // تطبيق Zoom أولًا (باسم التلميذ وبكلمة المرور)، وإلا الرابط
                val appUrl = reply.str("appUrl")
                var opened = false
                if (appUrl != null) {
                    opened = try {
                        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(appUrl)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                        true
                    } catch (e: Exception) {
                        false
                    }
                }
                if (!opened && web != null) openUrl(context, web)
            } catch (e: ApiException) {
                joinError = e.userMessage
            } finally {
                joining = false
            }
        }
    }

    Box(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(20.dp))
            .background(Brush.linearGradient(listOf(LiveNavy2, LiveNavy)))
            .testTag("live-door")
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    Modifier
                        .size(10.dp)
                        .alpha(if (live && (now / 1000) % 2 == 1L) 0.35f else 1f)
                        .clip(CircleShape)
                        .background(LiveDot)
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    T("doorLive") + " · " + T(if (live) "liveNow" else if (next == null) "liveNone" else "liveNext"),
                    color = LiveGold, fontSize = 13.sp, fontWeight = FontWeight.SemiBold
                )
            }
            if (next != null) {
                Text(next.str("title") ?: "", color = Color.White, fontFamily = ElMessiri, fontWeight = FontWeight.Bold, fontSize = 19.sp, lineHeight = 28.sp)
                parseIso(next.str("startsAt"))?.let {
                    Text(formatDate(it, "EEEE d MMMM yyyy، HH:mm"), color = Color.White.copy(alpha = 0.8f), fontSize = 13.sp)
                }
                when (val state = joinState(next, now)) {
                    JoinState.Open -> {
                        Box(
                            Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(14.dp))
                                .background(LiveGold)
                                .clickable(enabled = !joining && app.online) { join(next) }
                                .padding(vertical = 12.dp)
                                .testTag("live-join"),
                            contentAlignment = Alignment.Center
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                if (joining) CircularProgressIndicator(color = LiveNavy, strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
                                else Icon(Icons.Filled.Videocam, null, tint = LiveNavy)
                                Spacer(Modifier.width(8.dp))
                                Text(T("liveJoin"), color = LiveNavy, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                            }
                        }
                        if (next.str("provider") == "ZOOM") Text(T("liveZoomHint"), color = Color.White.copy(alpha = 0.75f), fontSize = 12.sp)
                    }
                    is JoinState.OpensAt -> {
                        parseIso(next.str("startsAt"))?.let { Countdown(it, now) }
                        Text(T("liveJoinOpensHint"), color = Color.White.copy(alpha = 0.75f), fontSize = 12.sp)
                    }
                    else -> Unit
                }
                joinError?.let { Text(it, color = LiveGold, fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
            } else {
                Text(T("liveNoneBody"), color = Color.White.copy(alpha = 0.85f), fontSize = 14.sp)
            }
            val later = upcoming.filter { joinState(it, now) != JoinState.Closed && it !== next }.take(3)
            if (later.isNotEmpty()) {
                HorizontalDivider(color = Color.White.copy(alpha = 0.2f))
                Text(T("liveLater"), color = LiveGold, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                later.forEach { s ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(s.str("title") ?: "", color = Color.White, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                        parseIso(s.str("startsAt"))?.let {
                            Spacer(Modifier.width(8.dp))
                            Text(formatDate(it, "d MMM، HH:mm"), color = Color.White.copy(alpha = 0.75f), fontSize = 12.sp)
                        }
                    }
                }
            }
            Spacer(Modifier.height(2.dp))
        }
        Box(
            Modifier
                .align(Alignment.BottomCenter)
                .padding(horizontal = 18.dp)
                .fillMaxWidth()
                .height(3.dp)
                .background(LiveBar)
        )
    }
}

@Composable
private fun Countdown(start: Long, now: Long) {
    val seconds = ((start - now) / 1000).coerceAtLeast(0)
    val days = seconds / 86_400
    val hours = (seconds % 86_400) / 3600
    val minutes = (seconds % 3600) / 60
    val secs = seconds % 60
    val parts = if (days > 0) listOf(days to T("liveDays"), hours to T("liveHours"), minutes to T("liveMinutes"))
    else listOf(hours to T("liveHours"), minutes to T("liveMinutes"), secs to T("liveSeconds"))
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.testTag("live-countdown")) {
        parts.forEach { (n, label) ->
            Column(
                Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(12.dp))
                    .background(Color.White.copy(alpha = 0.1f))
                    .padding(vertical = 8.dp),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Text(n.toString(), color = Color.White, fontWeight = FontWeight.Bold, fontSize = 20.sp)
                Text(label, color = Color.White.copy(alpha = 0.75f), fontSize = 11.sp)
            }
        }
    }
}

// ── قائمة باب واحد ──

@Composable
fun CourseDoorScreen(slug: String, doorSlug: String) {
    val nav = LocalNav.current
    val app = LocalApp.current
    val door = CourseDoor.from(doorSlug)
    val path = "/api/v1/ios/courses/" + enc(slug)
    val load = rememberLoad(path)
    val data = load.value
    Screen(doorTitle(door)) { padding ->
        RefreshList(padding, load.loading && data != null, { load.load(path, force = true) }) {
            when {
                data == null && load.error != null -> item { FailureView(load.error!!) { app.scope.launchLoad(load, path) } }
                data == null -> item { LoadingView() }
                else -> {
                    if (door == CourseDoor.RECORDED) item { Text(T("recordedHint"), color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 13.sp) }
                    if (door == CourseDoor.PRACTICE) {
                        val lessons = practiceLessons(data)
                        if (lessons.isNotEmpty()) {
                            item { SectionTitle(T("practiceUnderLessons")) }
                            items(lessons) { l ->
                                CourseItemRow(l, trailing = {
                                    Text(doorCountText(practiceCount(l), CourseDoor.PRACTICE), color = Brand.success.readable(), fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                }) { nav.go("lesson/" + enc(it)) }
                            }
                        }
                    }
                    sectionsFor(data, door).forEach { (kind, list) ->
                        item { SectionTitle(sectionTitle(kind)) }
                        items(list) { CourseItemRow(it) { s -> nav.go("lesson/" + enc(s)) } }
                    }
                    if (doorCount(data, door) == 0) item {
                        EmptyView(
                            T(
                                when (door) {
                                    CourseDoor.RECORDED -> "doorEmptyRecorded"
                                    CourseDoor.FILES -> "doorEmptyFiles"
                                    CourseDoor.PRACTICE -> "doorEmptyPractice"
                                }
                            ),
                            icon = doorIcon(door)
                        )
                    }
                }
            }
        }
    }
}

private fun sectionTitle(kind: String) = when (kind) {
    "lessons" -> T("sectionLessons")
    "videos" -> T("sectionVideos")
    "homework" -> T("sectionHomework")
    "tests" -> T("sectionTests")
    else -> T("sectionFiles")
}

/** فيديو: النوع VIDEO أو للعنصر مزوّد فيديو (حصة مسجلة بفيديو Bunny/يوتيوب). */
private fun hasVideo(item: JsonObject) = item.str("type") == "VIDEO" || !item.str("videoProvider").isNullOrBlank()

@Composable
fun CourseItemRow(item: JsonObject, trailing: @Composable (() -> Unit)? = null, open: (String) -> Unit) {
    val type = if (hasVideo(item)) "VIDEO" else item.str("type")
    val session = item.int("session")
    RowItem(
        title = item.text("displayTitle") ?: item.str("title") ?: "",
        subtitle = listOfNotNull(session?.let { Tf("sessionNumber", it) }, item.str("type")?.let { T("type.$it") }).joinToString(" · "),
        icon = iconFor(type),
        tint = colorFor(type),
        trailing = trailing
    ) { open(item.str("slug") ?: "") }
}

// ── «تدرّب على هذا الدرس» ──

/** تمارين بنك مدرسة تحت درس الدورة: لعبة البطاقات أو الموضوع، بربط الدورة (الاشتراك لا تجربة PLAY). */
@Composable
fun LessonPracticeCard(items: List<JsonObject>) {
    val nav = LocalNav.current
    CardBox(Modifier.testTag("lesson-practice")) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Filled.TrackChanges, null, tint = MaterialTheme.colorScheme.primary)
            Spacer(Modifier.width(8.dp))
            Text(T("lessonPracticeTitle"), fontFamily = ElMessiri, fontWeight = FontWeight.Bold, fontSize = 17.sp)
        }
        items.forEach { p ->
            val link = p.str("linkId") ?: return@forEach
            val ref = p.str("refId") ?: return@forEach
            val isLesson = p.str("kind") == "LESSON"
            val tint = if (isLesson) Brand.blue else Orange
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(16.dp))
                    .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f))
                    .clickable {
                        val q = "?practice=" + enc(link)
                        nav.go((if (isLesson) "cardlesson/" else "set/") + enc(ref) + q)
                    }
                    .padding(12.dp)
                    .testTag("practice-$link"),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(
                    Modifier
                        .size(44.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .background(tint.readable().copy(alpha = 0.12f)),
                    contentAlignment = Alignment.Center
                ) { Icon(if (isLesson) Icons.Filled.SportsEsports else Icons.Filled.EditNote, null, tint = tint.readable()) }
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(p.str("title") ?: "", fontWeight = FontWeight.Bold, fontSize = 14.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
                    p.text("subtitle")?.let { Text(it, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1) }
                    val pct = p.int("bestPct")
                    if (pct != null) {
                        LinearProgressIndicator(progress = { pct.coerceIn(0, 100) / 100f }, color = Brand.success, modifier = Modifier.fillMaxWidth())
                        Text(p.text("bestLabel") ?: "$pct%", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    } else {
                        Text(T(if (isLesson) "lessonPracticeNotPlayed" else "lessonPracticeNotTried"), fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                Spacer(Modifier.width(8.dp))
                Text(
                    T(if (isLesson) "lessonPracticePlay" else "lessonPracticeStart"),
                    color = Color.White, fontWeight = FontWeight.Bold, fontSize = 14.sp,
                    modifier = Modifier
                        .clip(CircleShape)
                        .background(Brand.blue)
                        .padding(horizontal = 14.dp, vertical = 8.dp)
                )
            }
        }
    }
}
