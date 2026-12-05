package com.guardian.app.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

val Cyan = Color(0xFF2EE6D6)
val Green = Color(0xFF36E07F)
val Amber = Color(0xFFFFB63D)
val Red = Color(0xFFFF4D5E)
val Bg = Color(0xFF070B14)
val Card = Color(0xFF111B30)
val TxtDim = Color(0xFF8DA2C9)

private val DarkColors = darkColorScheme(
    primary = Cyan,
    onPrimary = Color(0xFF04131A),
    secondary = Green,
    background = Bg,
    surface = Card,
    onBackground = Color(0xFFE8EEFC),
    onSurface = Color(0xFFE8EEFC),
    error = Red
)

@Composable
fun GuardianTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = DarkColors,
        typography = Typography(),
        content = content
    )
}
