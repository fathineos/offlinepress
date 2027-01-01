plugins {
    alias(libs.plugins.android.app)
    alias(libs.plugins.compose.compiler)
}

android {
    namespace = "app.offlinepress.android"
    compileSdk { version = release(37) { minorApiLevel = 1 } }
    defaultConfig {
        applicationId = "app.offlinepress"
        minSdk = 26
        targetSdk = 37
        versionCode = 10
        versionName = "0.1.8"
    }
    // Code and resources nothing uses are left out.
    buildTypes.getByName("release") { isMinifyEnabled = true; isShrinkResources = true; proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt")) }
    // The database library comes once for each kind of processor: phones' only. The emulated phone needs a computer's: -Pemulated.
    buildTypes.getByName("release") { ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") + if (providers.gradleProperty("emulated").isPresent) listOf("x86_64") else emptyList() } }
    // For the Play Store: OP_KEYS is a folder outside the repo with upload.jks and its password. Without it, release builds are unsigned.
    providers.environmentVariable("OP_KEYS").orNull?.let { keys ->
        val word = providers.fileContents(layout.projectDirectory.file("$keys/password")).asText.get().trim()
        signingConfigs.create("upload") { storeFile = file("$keys/upload.jks"); storePassword = word; keyAlias = "upload"; keyPassword = word }
        buildTypes.getByName("release") { signingConfig = signingConfigs.getByName("upload") }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }
}

dependencies {
    implementation(project(":shared"))
    implementation(libs.activity.compose)
    implementation(libs.splash)
    implementation(libs.compose.runtime)
    implementation(libs.compose.foundation)
    implementation(libs.compose.ui)
}
