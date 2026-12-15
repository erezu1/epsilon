import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// The release key and its password live outside the repo, in ~/.epsilon-android/ (see README.md)
val keyDir = File(System.getProperty("user.home"), ".epsilon-android")
val keyProps = Properties().apply {
    val f = File(keyDir, "keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

android {
    namespace = "io.github.erezu1.epsilon"
    compileSdk = 35

    defaultConfig {
        applicationId = "io.github.erezu1.epsilon"
        minSdk = 26
        targetSdk = 35
        versionCode = 6
        versionName = "1.5"
    }

    signingConfigs {
        if (keyProps.isNotEmpty()) {
            create("release") {
                storeFile = File(keyDir, keyProps.getProperty("storeFile", "release.jks"))
                storePassword = keyProps.getProperty("storePassword")
                keyAlias = keyProps.getProperty("keyAlias")
                keyPassword = keyProps.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (keyProps.isNotEmpty()) signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        buildConfig = true                         // (BuildConfig.VERSION_CODE, for the update check)
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    implementation("androidx.security:security-crypto:1.0.0")

    testImplementation("junit:junit:4.13.2")
    // the real org.json for the plain unit tests (android.jar's copy is a stub there)
    testImplementation("org.json:json:20240303")
}

// ./gradlew testReleaseUnitTest -Ppicks=<picks.json> -Pswipes=<swipes.json> prints what the notification would say
tasks.withType<Test>().configureEach {
    project.findProperty("picks")?.let { systemProperty("picks", it) }
    project.findProperty("swipes")?.let { systemProperty("swipes", it) }
    outputs.upToDateWhen { false }
    testLogging {
        events("passed", "failed")
        showStandardStreams = true
        exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
    }
}
