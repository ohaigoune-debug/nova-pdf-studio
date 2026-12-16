package dz.madrasa.app.ui

import androidx.compose.material.icons.filled.SupportAgent
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.AccountCircle
import androidx.compose.material.icons.filled.SportsEsports
import dz.madrasa.app.R
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.foundation.Image
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.filled.MenuBook
import androidx.compose.material.icons.filled.Assignment
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Forum
import androidx.compose.material.icons.filled.PhoneAndroid
import androidx.compose.material.icons.filled.PlayCircle
import androidx.compose.material.icons.filled.School
import androidx.compose.material.icons.filled.WorkspacePremium
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dz.madrasa.app.T
import dz.madrasa.app.Tf
import dz.madrasa.app.objs
import dz.madrasa.app.str
import dz.madrasa.app.text
import java.util.Calendar
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

fun enc(value: String): String = Uri.encode(value)

private const val HOME = "/api/v1/ios/home"

@Composable
fun HomeScreen() {
    val app = LocalApp.current
    val nav = LocalNav.current
    val load = rememberLoad(HOME)

    LaunchedEffect(app.phoneRequired) {
        // حساب جديد: يُفتح تأكيد الهاتف وحده مرة واحدة حين يطلبه الخادم
        if (app.phoneRequired && app.takePhonePrompt()) nav.go("phone")
    }

    Screen(T("appName"), back = false, logo = true) { padding ->
        RefreshList(padding, load.loading && load.value != null, { load.load(HOME, force = true) }) {
            item { Greeting(app.session?.name) }
            if (load.value != null && (load.savedAt != null || !app.online)) item { OfflineBanner(load.savedAt) }
            if (app.phoneRequired) item {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(MaterialTheme.colorScheme.primaryContainer)
                        .clickable { nav.go("phone") }
                        .padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(Icons.Filled.PhoneAndroid, null, tint = MaterialTheme.colorScheme.primary)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(T("phoneTitle"), fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onPrimaryContainer)
                        Text(T("phoneBody"), fontSize = 12.sp, color = MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.85f))
                    }
                    Icon(Icons.AutoMirrored.Filled.KeyboardArrowLeft, null, tint = MaterialTheme.colorScheme.onPrimaryContainer)
                }
            }
            // «ماذا تريد اليوم؟» وأيقونات كبيرة بلون كل باب، كما في رئيسية المنصة
            item { SectionTitle(T("homeDoorsTitle")) }
            item {
                val courses = load.value.objs("courses")
                val active = courses.filter { it.str("status") == "ACTIVE" }
                val coursesHint = when {
                    active.size == 1 -> active.first().str("title") ?: T("coursesTileHint")
                    active.size > 1 -> Tf("coursesActiveCount", active.size)
                    else -> T("coursesTileHint")
                }
                val tiles = listOf(
                    HomeDoor(T("myCourses"), coursesHint, Icons.Filled.FolderOpen, Brand.blue) { app.pendingTab = "courses" },
                    HomeDoor(T("tabPlay"), T("playTileHint"), Icons.Filled.SportsEsports, Brand.magenta) { app.pendingTab = "play" },
                    HomeDoor(T("bacBankShort"), T("bacTileHint"), Icons.Filled.WorkspacePremium, Brand.gold) { nav.go("bac") },
                    HomeDoor(T("testsBank"), T("testsTileHint"), Icons.Filled.Assignment, Brand.amber) { nav.go("tests") },
                    HomeDoor(T("supportTitle"), T("supportTileHint"), Icons.Filled.SupportAgent, Brand.success) { nav.go("support") },
                    HomeDoor(T("tabAccount"), T("accountTileHint"), Icons.Filled.AccountCircle, Brand.navyLight) { app.pendingTab = "account" }
                )
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    tiles.chunked(2).forEach { pair ->
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            pair.forEach { d -> GradientTile(d.title, d.hint, d.icon, listOf(d.tone), Modifier.weight(1f), onClick = d.open) }
                            if (pair.size == 1) Spacer(Modifier.weight(1f))
                        }
                    }
                }
            }
            if (load.value == null && load.error != null) item { FailureView(load.error!!) { app.scope.launchLoad(load, HOME) } }
        }
    }
}

private class HomeDoor(val title: String, val hint: String, val icon: androidx.compose.ui.graphics.vector.ImageVector, val tone: Color, val open: () -> Unit)

/** شريط الهوية الكحلي (brand-band) في رأس رئيسية المنصة: اليوم والتاريخ ثم التحيّة بخط العناوين. */
@Composable
private fun Greeting(name: String?) {
    val hour = Calendar.getInstance().get(Calendar.HOUR_OF_DAY)
    val salute = if (hour in 5..11) T("goodMorning") else T("goodEvening")
    val first = name?.trim()?.split(" ")?.firstOrNull()?.takeIf { it.isNotEmpty() }
    Box(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(20.dp))
            .background(Brand.band)
    ) {
        Image(
            painterResource(R.drawable.brand_band), contentDescription = null,
            contentScale = ContentScale.Crop, modifier = Modifier.matchParentSize()
        )
        Box(
            Modifier
                .matchParentSize()
                .background(Brush.horizontalGradient(listOf(Color(0x000F2544), Color(0x730F2544), Color(0xD10F2544))))
        )
        Column(Modifier.padding(horizontal = 20.dp, vertical = 20.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(formatDate(System.currentTimeMillis(), "EEEE d MMMM"), color = Brand.goldSoft, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            Text(
                if (first != null) Tf("greeting", salute, first) else salute,
                color = Color.White, fontFamily = ElMessiri, fontWeight = FontWeight.Bold, fontSize = 26.sp, lineHeight = 36.sp
            )
            Text(T("homeIntro"), color = Color.White.copy(alpha = 0.85f), fontSize = 13.sp)
        }
    }
}

@Composable
fun MyCoursesScreen(root: Boolean = false) {
    val nav = LocalNav.current
    val app = LocalApp.current
    val load = rememberLoad(HOME)
    Screen(T("myCourses"), back = !root) { padding ->
        RefreshList(padding, load.loading && load.value != null, { load.load(HOME, force = true) }) {
            if (load.value != null && load.savedAt != null) item { OfflineBanner(load.savedAt) }
            val courses = load.value.objs("courses")
            when {
                load.value == null && load.error != null -> item { FailureView(load.error!!) { app.scope.launchLoad(load, HOME) } }
                load.value == null -> item { LoadingView() }
                courses.isEmpty() -> item { EmptyView(T("noCourses"), icon = Icons.Filled.School) }
                else -> items(courses) { c ->
                    val ended = c.str("status") == "ENDED"
                    val ends = parseIso(c.str("accessEndsOn"))
                    val subtitle = listOfNotNull(
                        c.text("teacherName"), c.text("season"),
                        if (ended) T("courseEnded") else ends?.let { Tf("accessEnds", formatDate(it, "d MMMM yyyy")) }
                    ).joinToString(" · ")
                    RowItem(c.str("title") ?: "", subtitle, Icons.Filled.School, if (ended) Color.Gray else Brand.navy) {
                        nav.go("course/" + enc(c.str("slug") ?: ""))
                    }
                }
            }
        }
    }
}

fun CoroutineScope.launchLoad(load: Loaded, path: String) {
    launch { load.load(path, force = true) }
}

@Composable
fun LessonLinkRow(slug: String, title: String, summary: String?, type: String?, open: (String) -> Unit) {
    RowItem(title, summary ?: type?.let { T("type.$it") }, iconFor(type), colorFor(type)) { open(slug) }
}

fun iconFor(type: String?) = when (type) {
    "VIDEO" -> Icons.Filled.PlayCircle
    "PDF" -> Icons.Filled.Description
    "QUIZ", "EXERCISE" -> Icons.Filled.Assignment
    else -> Icons.AutoMirrored.Filled.MenuBook
}

fun colorFor(type: String?) = when (type) {
    "VIDEO" -> Brand.danger
    "PDF" -> Brand.teal
    "QUIZ", "EXERCISE" -> Brand.amber
    else -> Brand.blue
}
