import java.io.File

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

val stableStorePath = System.getenv("VENDOR_MONITOR_STORE_FILE")?.trim().orEmpty()
val stableStorePassword = System.getenv("VENDOR_MONITOR_STORE_PASSWORD")?.trim().orEmpty()
val stableKeyAlias = System.getenv("VENDOR_MONITOR_KEY_ALIAS")?.trim().orEmpty()
val stableKeyPassword = System.getenv("VENDOR_MONITOR_KEY_PASSWORD")?.trim().orEmpty()
val stableStoreFile = stableStorePath.takeIf { it.isNotEmpty() }?.let { File(it) }
val useStableSigning = stableStoreFile != null &&
    stableStoreFile.isFile &&
    stableStorePassword.isNotEmpty() &&
    stableKeyAlias.isNotEmpty() &&
    stableKeyPassword.isNotEmpty()

android {
    namespace = "com.reelmino.vendormonitor"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.reelmino.vendormonitor"
        minSdk = 26
        targetSdk = 35
        versionCode = 3
        versionName = "1.1.0"
    }

    signingConfigs {
        if (useStableSigning) {
            getByName("debug") {
                storeFile = stableStoreFile
                storePassword = stableStorePassword
                keyAlias = stableKeyAlias
                keyPassword = stableKeyPassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    implementation("androidx.security:security-crypto:1.0.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    testImplementation("junit:junit:4.13.2")
    debugImplementation("androidx.compose.ui:ui-tooling")
}
