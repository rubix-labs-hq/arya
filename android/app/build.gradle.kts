plugins {
    id("com.android.application")
}

// Signing inputs come from Gradle properties or the environment, never from this repository.
fun secret(name: String): String? = (findProperty(name) as String?) ?: System.getenv(name)

android {
    namespace = "app.editwitharya"
    compileSdk = 37

    defaultConfig {
        applicationId = "app.editwitharya"
        minSdk = 26
        targetSdk = 37
        versionCode = (secret("ARYA_ANDROID_VERSION_CODE") ?: "1").toInt()
        versionName = "1.0.0"
    }

    signingConfigs {
        create("upload") {
            secret("ARYA_UPLOAD_STORE_FILE")?.let { storeFile = file(it) }
            storePassword = secret("ARYA_UPLOAD_STORE_PASSWORD")
            keyAlias = secret("ARYA_UPLOAD_KEY_ALIAS") ?: "upload"
            keyPassword = secret("ARYA_UPLOAD_KEY_PASSWORD") ?: secret("ARYA_UPLOAD_STORE_PASSWORD")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // Unsigned when no upload key is configured (CI); release.sh always supplies one.
            if (secret("ARYA_UPLOAD_STORE_FILE") != null) signingConfig = signingConfigs.getByName("upload")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.8.0")
}
