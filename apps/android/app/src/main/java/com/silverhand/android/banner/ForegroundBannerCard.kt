package com.silverhand.android.banner

import android.graphics.Bitmap
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.silverhand.android.R

internal data class ForegroundBannerContent(
    val title: String,
    val subtitle: String?,
    val body: String?,
    val avatarPending: Boolean,
)

@Composable
internal fun ForegroundBannerCard(
    notice: ForegroundBannerContent,
    avatar: Bitmap?,
    loading: Boolean,
    openFocus: FocusRequester,
    closeFocus: FocusRequester,
    focused: (String) -> Unit,
    opened: () -> Unit,
    closed: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val openLabel = stringResource(R.string.foreground_banner_open)
    val dismissLabel = stringResource(R.string.foreground_banner_dismiss)
    val fontScale = LocalDensity.current.fontScale
    val textStyle = TextStyle(
        fontFamily = FontFamily.SansSerif,
        color = colors.onSurface,
        platformStyle = PlatformTextStyle(includeFontPadding = false),
        lineHeightStyle = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.None),
    )
    Box(Modifier.fillMaxWidth().padding(1.dp).semantics {
        isTraversalGroup = true
        liveRegion = LiveRegionMode.Polite
    }) {
        Box(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp)) {
            Row(
                Modifier.fillMaxWidth().focusRequester(openFocus)
                    .onFocusChanged { if (it.isFocused) focused("open") }
                    .clickable(onClickLabel = openLabel, onClick = opened)
                    .padding(start = 4.dp, end = 44.dp, top = 4.dp, bottom = 4.dp)
                    .semantics(mergeDescendants = true) { role = Role.Button },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    Modifier.size(36.dp).clip(CircleShape).background(colors.surfaceVariant)
                        .clearAndSetSemantics { },
                    contentAlignment = Alignment.Center,
                ) {
                    if (avatar != null) {
                        Image(avatar.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                    } else if (!loading) {
                        val color = colors.onSurfaceVariant
                        Canvas(Modifier.size(24.dp)) {
                            drawCircle(color, size.width / 6, Offset(size.width / 2, size.height / 3))
                            drawArc(color, 180f, 180f, false, Offset(size.width / 6, size.height * .54f),
                                androidx.compose.ui.geometry.Size(size.width * 2 / 3, size.height / 2),
                                style = androidx.compose.ui.graphics.drawscope.Stroke(2.dp.toPx()))
                        }
                    }
                }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(notice.title, style = textStyle.copy(fontSize = 15.sp, lineHeight = 21.sp, fontWeight = FontWeight.Bold))
                    notice.subtitle?.takeIf(String::isNotBlank)?.let {
                        Text(it, style = textStyle.copy(fontSize = 13.sp, lineHeight = 18.2.sp, color = colors.onSurfaceVariant),
                            maxLines = if (fontScale > 1f) 2 else 1, overflow = TextOverflow.Ellipsis)
                    }
                    notice.body?.takeIf(String::isNotBlank)?.let {
                        Text(it, style = textStyle.copy(fontSize = 14.sp, lineHeight = 19.6.sp),
                            maxLines = if (fontScale > 1f) 3 else 1, overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.semantics { contentDescription = it })
                    }
                }
            }
        }
        val closeTop = maxOf(1f, 17f + 21f * fontScale / 2 - 24f)
        IconButton(
            onClick = closed,
            modifier = Modifier.align(Alignment.TopEnd).offset(x = (-1).dp, y = closeTop.dp)
                .size(48.dp).focusRequester(closeFocus)
                .onFocusChanged { if (it.isFocused) focused("dismiss") }.semantics { contentDescription = dismissLabel },
        ) {
            val color = colors.onSurface
            Canvas(Modifier.size(24.dp)) {
                drawLine(color, Offset(size.width * .3f, size.height * .3f), Offset(size.width * .7f, size.height * .7f), 2.dp.toPx(), StrokeCap.Round)
                drawLine(color, Offset(size.width * .7f, size.height * .3f), Offset(size.width * .3f, size.height * .7f), 2.dp.toPx(), StrokeCap.Round)
            }
        }
    }
}
