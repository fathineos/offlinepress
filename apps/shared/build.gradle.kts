plugins {
    alias(libs.plugins.multiplatform)
    alias(libs.plugins.serialization)
    alias(libs.plugins.compose.compiler)
    alias(libs.plugins.compose)
    alias(libs.plugins.android.library)
}

kotlin {
    jvmToolchain(21)
    android {
        namespace = "app.offlinepress.shared"
        compileSdk { version = release(37) { minorApiLevel = 1 } }
        minSdk = 26
    }
    jvm() // the tests: sync and storage, without a phone
    iosArm64()
    iosSimulatorArm64()

    sourceSets {
        commonMain.dependencies {
            implementation(libs.compose.runtime)
            implementation(libs.compose.foundation)
            implementation(libs.compose.material3)
            implementation(libs.compose.ui)
            api(libs.ktor.core)
            api(libs.coroutines.core)
            api(libs.json)
            api(libs.sqlite)
            api(libs.okio)
            implementation(libs.ksoup)
            implementation(libs.coil)
        }
        androidMain.dependencies {
            implementation(libs.ktor.okhttp)
            implementation(libs.coroutines.android)
            implementation(libs.activity.compose)
            implementation(libs.media3.exoplayer)
            implementation(libs.media3.session)
            implementation(libs.media3.ui)
            implementation(libs.core)
        }
        iosMain.dependencies { implementation(libs.ktor.darwin) }
        jvmMain.dependencies { implementation(libs.ktor.okhttp) }
        jvmTest.dependencies {
            implementation(kotlin("test"))
            implementation(libs.coroutines.swing)
            implementation(compose.desktop.currentOs) // draws the screens for the pictures
        }
    }
}

tasks.withType<Test>().configureEach {
    environment("OP_TEST_SERVER", System.getenv("OP_TEST_SERVER") ?: "")
    environment("OP_SHOTS", layout.buildDirectory.dir("screens").get().asFile.path)
    testLogging { events("passed", "failed"); exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}
