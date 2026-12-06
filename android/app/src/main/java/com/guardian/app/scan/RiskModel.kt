package com.guardian.app.scan

enum class RiskLevel { HIGH, MEDIUM, LOW, TRUSTED }

/** 單一 App 的掃描結果。 */
data class AppRisk(
    val label: String,
    val packageName: String,
    val level: RiskLevel,
    val score: Int,
    val reasons: List<String>,
    val isSystem: Boolean,
    val installerName: String?,
    val isTrustedSource: Boolean = false
)
