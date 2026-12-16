package dz.madrasa.app.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dz.madrasa.app.R

/**
 * هوية مدرسة v2 «بوابة المعرفة»، منقولة حرفيًّا من المنصة (platform/src/app/globals.css):
 * الأزرق #3155F5 للإجراء، الكحلي #111B35 للنص، الليموني #D9FA63 مساعد محدود (بكتابة كحلية عليه)،
 * الأبيض الدافئ #F6F5F0 للخلفية، وألوان الحالات دلالية. الأسماء القديمة باقية حتى لا تتغيّر الشاشات.
 */
object Brand {
    val navy = Color(0xFF111B35)
    val blue = Color(0xFF3155F5)
    val blueHover = Color(0xFF2646D6)
    /** secondary في المنصة */
    val sky = Color(0xFFEBEFFF)
    val skyInk = Color(0xFF263FC6)
    val warm = Color(0xFFF6F5F0)
    val lime = Color(0xFFD9FA63)
    val success = Color(0xFF157548)
    val danger = Color(0xFFB42318)
    val amber = Color(0xFF8A5300)
    /** cyan المنصة hsl(191.7 60% 40.2%) */
    val teal = Color(0xFF298CA4)
    val tealLight = Color(0xFF3AA6C0)
    /** purple المنصة hsl(270 38.3% 52.9%) */
    val violet = Color(0xFF8759B5)
    val violetLight = Color(0xFF9E78C6)
    val navyLight = Color(0xFF34415F)
    val blueLight = Color(0xFF5A77F7)
    val green = Color(0xFF157548)
    val greenLight = Color(0xFF2A9463)
    /** ذهبي «تفعيل دورة» وموعد الحصة في شريط الهوية */
    val gold = Color(0xFF9A772C)
    val goldSoft = Color(0xFFE6CF95)
    /** لون «العب» في أيقونات الرئيسية */
    val magenta = Color(0xFFC11574)
    /** الشريط الكحلي (brand-band) في رأس الرئيسية */
    val band = Color(0xFF0F2544)
    val liveRed = Color(0xFFF04438)
}

private val LightColors = lightColorScheme(
    primary = Brand.blue,
    onPrimary = Color.White,
    primaryContainer = Brand.sky,
    onPrimaryContainer = Brand.skyInk,
    secondary = Brand.navy,
    onSecondary = Color.White,
    secondaryContainer = Brand.sky,
    onSecondaryContainer = Brand.skyInk,
    tertiary = Brand.lime,
    onTertiary = Brand.navy,
    background = Brand.warm,
    onBackground = Brand.navy,
    surface = Color.White,
    onSurface = Brand.navy,
    surfaceVariant = Color(0xFFEEF0F5),
    onSurfaceVariant = Color(0xFF59647A),
    surfaceContainer = Color.White,
    surfaceContainerLow = Color.White,
    surfaceContainerHigh = Color(0xFFEEF0F5),
    error = Brand.danger,
    onError = Color.White,
    outline = Color(0xFF8B96AB),
    outlineVariant = Color(0xFFD7DDE8)
)

private val DarkColors = darkColorScheme(
    primary = Color(0xFF92AAFF),
    onPrimary = Brand.navy,
    primaryContainer = Color(0xFF26334F),
    onPrimaryContainer = Color(0xFFE2E8FF),
    secondary = Color(0xFFE2E8FF),
    onSecondary = Brand.navy,
    secondaryContainer = Color(0xFF26334F),
    onSecondaryContainer = Color(0xFFE2E8FF),
    tertiary = Brand.lime,
    onTertiary = Brand.navy,
    background = Color(0xFF0E1528),
    onBackground = Brand.warm,
    surface = Color(0xFF17223B),
    onSurface = Brand.warm,
    surfaceVariant = Color(0xFF22304A),
    onSurfaceVariant = Color(0xFFBBC5DA),
    surfaceContainer = Color(0xFF17223B),
    surfaceContainerLow = Color(0xFF17223B),
    surfaceContainerHigh = Color(0xFF22304A),
    error = Color(0xFFFFB4AB),
    onError = Color(0xFF4B110D),
    outline = Color(0xFF6E809F),
    outlineVariant = Color(0xFF394966)
)

/** IBM Plex Sans Arabic لنص الواجهة (400–700) و El Messiri للعناوين (500–700)، كما في المنصة — رخصة OFL في assets/licenses. */
val PlexArabic = FontFamily(
    Font(R.font.plex_regular, FontWeight.Normal),
    Font(R.font.plex_medium, FontWeight.Medium),
    Font(R.font.plex_semibold, FontWeight.SemiBold),
    Font(R.font.plex_bold, FontWeight.Bold)
)

val ElMessiri = FontFamily(
    Font(R.font.messiri_medium, FontWeight.Normal),
    Font(R.font.messiri_medium, FontWeight.Medium),
    Font(R.font.messiri_semibold, FontWeight.SemiBold),
    Font(R.font.messiri_bold, FontWeight.Bold)
)

private val base = Typography()

private fun TextStyle.body() = copy(fontFamily = PlexArabic)
private fun TextStyle.heading() = copy(fontFamily = ElMessiri, fontWeight = FontWeight.Bold)

private val MadrasaType = Typography(
    displayLarge = base.displayLarge.heading(),
    displayMedium = base.displayMedium.heading(),
    displaySmall = base.displaySmall.heading(),
    headlineLarge = base.headlineLarge.heading(),
    headlineMedium = base.headlineMedium.heading(),
    headlineSmall = base.headlineSmall.heading(),
    titleLarge = base.titleLarge.heading(),
    titleMedium = base.titleMedium.body(),
    titleSmall = base.titleSmall.body(),
    bodyLarge = base.bodyLarge.body().copy(lineHeight = 26.sp),
    bodyMedium = base.bodyMedium.body().copy(lineHeight = 22.sp),
    bodySmall = base.bodySmall.body(),
    labelLarge = base.labelLarge.body().copy(fontWeight = FontWeight.SemiBold),
    labelMedium = base.labelMedium.body().copy(fontWeight = FontWeight.SemiBold),
    labelSmall = base.labelSmall.body().copy(fontWeight = FontWeight.SemiBold)
)

/** --radius: 18px في المنصة؛ الأزرار والحقول rounded-md (14)، البطاقات rounded-xl/2xl */
private val MadrasaShapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = RoundedCornerShape(14.dp),
    medium = RoundedCornerShape(18.dp),
    large = RoundedCornerShape(20.dp),
    extraLarge = RoundedCornerShape(24.dp)
)

@Composable
fun MadrasaTheme(appearance: String, content: @Composable () -> Unit) {
    val dark = when (appearance) {
        "dark" -> true
        "light" -> false
        else -> isSystemInDarkTheme()
    }
    MaterialTheme(colorScheme = if (dark) DarkColors else LightColors, typography = MadrasaType, shapes = MadrasaShapes) {
        // الواجهة عربية من اليمين إلى اليسار أيًّا كانت لغة الهاتف
        CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
            content()
        }
    }
}
