plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val hudBaseUrl: String = (project.findProperty("VISION_HUD_URL") as String?)
    ?: "https://ais-pre-lnvekkvybdbrztj6qnavrh-661265825211.europe-west3.run.app"

android {
    namespace = "com.vision.mindscape.assistant"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.vision.mindscape.assistant"
        minSdk = 28
        targetSdk = 34
        versionCode = 1
        versionName = "1.0.0"

        buildConfigField("String", "HUD_BASE_URL", "\"$hudBaseUrl\"")
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
        debug {
            isMinifyEnabled = false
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
        buildConfig = true
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.12.0")
    implementation("androidx.appcompat:appcompat:1.6.1")
    implementation("androidx.webkit:webkit:1.10.0")
}
