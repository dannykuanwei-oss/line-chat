plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "com.guardian.app"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.guardian.app"
        minSdk = 24
        targetSdk = 34
        versionCode = 1
        versionName = "1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    // 兩個版本共用同一套程式:
    //  full  = 全自動(含自動讀簡訊 / 無障礙讀畫面)→ 放 GitHub 側載
    //  play  = 合規版(拿掉上述自動功能,改「分享/貼上給 App 檢查」)→ 上 Google Play
    flavorDimensions += "edition"
    productFlavors {
        create("full") {
            dimension = "edition"
            buildConfigField("boolean", "AUTO_SCAN", "true")
        }
        create("play") {
            dimension = "edition"
            buildConfigField("boolean", "AUTO_SCAN", "false")
        }
    }

    compileOptions {
        isCoreLibraryDesugaringEnabled = true   // 讓 java.time 等 API 在 Android 7/7.1 也能用(WireGuard 需要)
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.09.02")
    implementation(composeBom)

    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-compose:1.9.2")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.6")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")
    implementation("androidx.documentfile:documentfile:1.0.1")

    // Google Play 訂閱(Premium 解鎖「清除病毒」功能)
    implementation("com.android.billingclient:billing-ktx:7.1.1")

    // 遠端 VPN(WireGuard):匯入設定檔連到外部 VPN 伺服器以隱藏 IP
    implementation("com.wireguard.android:tunnel:1.0.20260102")
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.2")

    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")

    debugImplementation("androidx.compose.ui:ui-tooling")
}
