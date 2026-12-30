import java.util.Properties
import javax.inject.Inject

plugins { id("com.android.application") }

// The app shows the same web files as the site. They are copied in on every build.
abstract class CopyWeb @Inject constructor(private val fs: FileSystemOperations) : DefaultTask() {
    @get:InputFiles abstract val source: ConfigurableFileCollection
    @get:OutputDirectory abstract val output: DirectoryProperty
    @TaskAction fun copy() { fs.sync { from(source); into(output) } }
}
val copyWeb = tasks.register<CopyWeb>("copyWeb") {
    source.from(listOf("index.html", "styles.css", "core.js", "drive.js", "app.js", "icon-192.png").map { rootProject.file("../$it") })
}
androidComponents.onVariants { it.sources.assets?.addGeneratedSourceDirectory(copyWeb, CopyWeb::output) }

val signing = Properties().apply {
    rootProject.file("signing/signing.properties").takeIf { it.exists() }?.inputStream()?.use { load(it) }
}

android {
    namespace = "com.surajd.rentmanager"
    compileSdk { version = release(37) { minorApiLevel = 1 } }
    defaultConfig {
        applicationId = "com.surajd.rentmanager"
        minSdk = 26
        targetSdk = 36
        versionCode = 5
        versionName = "5.0"
    }
    signingConfigs {
        if (signing.isNotEmpty()) create("release") {
            storeFile = rootProject.file("signing/release.jks")
            storePassword = signing.getProperty("password")
            keyAlias = "rentmanager"
            keyPassword = signing.getProperty("password")
        }
    }
    buildTypes {
        release { signingConfig = signingConfigs.findByName("release") }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20261213")
}
