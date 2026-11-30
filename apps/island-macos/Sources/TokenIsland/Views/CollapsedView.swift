import SwiftUI

// MARK: - Collapsed State (Notch-Attached Dynamic Island Capsule)
//
// Sits flush against the top screen bezel and fuses with the MacBook hardware
// camera notch in pure #000000:
//  - Left wing:  Token Island app icon
//  - Center:     empty camera exclusion zone matching the physical notch
//  - Right wing: OTA update icon when a new release is available/downloading,
//                otherwise the live / idle / offline status icon

struct CollapsedView: View {
    let summary: Summary
    let status: IslandStatus
    let offline: Bool
    var size: CGSize = DS.Size.island(expanded: false)
    var notchSize: CGSize = DS.Size.collapsed
    var updateState: UpdateState = .idle
    var animated: Bool = true
    var onTap: (() -> Void)? = nil
    var onUpdateTap: (() -> Void)? = nil

    @State private var pulseBright = true
    @State private var updateHovered = false

    private var wingWidth: CGFloat {
        if notchSize.height > 12 {
            return max(DS.Size.collapsedWingWidth, (size.width - notchSize.width) / 2)
        }
        return DS.Size.collapsedWingWidth
    }

    private var shouldPulse: Bool {
        if !animated { return false }
        if case .available = updateState { return true }
        if case .installing = updateState { return true }
        return !updateState.hasUpdate && status == .live
    }

    private var borderColor: Color {
        if updateState.hasUpdate {
            return DS.Palette.blue.opacity(0.45)
        }
        return offline ? DS.Palette.amber.opacity(0.55) : Color.white.opacity(0.11)
    }

    private var statusColor: Color {
        switch status {
        case .live: return DS.Palette.teal
        case .idle: return DS.Palette.inkDim
        case .offline: return DS.Palette.amber
        }
    }

    private var statusSymbolName: String {
        switch status {
        case .live: return "waveform"
        case .idle: return "moon.fill"
        case .offline: return "wifi.slash"
        }
    }

    private var accessibilityText: String {
        let base = "Token Island (\(status.label)). Today \(Fmt.tokensFull(summary.today.totalTokens)) tokens, estimated cost \(Fmt.cost(summary.today.costUsd))"
        if let release = updateState.availableRelease {
            return "\(base). Update \(release.tagName) available."
        }
        return base
    }

    var body: some View {
        let shape = NotchAttachedShape(bottomRadius: DS.Space.collapsedBottomCorner)

        ZStack {
            shape.fill(DS.Palette.notchBlack)

            HStack(spacing: 0) {
                HStack(spacing: 0) {
                    appIconWing
                        .frame(width: wingWidth, height: size.height, alignment: .center)

                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
                .onTapGesture { onTap?() }

                rightWing
                    .frame(width: wingWidth, height: size.height, alignment: .center)
            }
        }
        .frame(width: size.width, height: size.height)
        .clipShape(shape)
        .overlay(
            NotchAttachedBorder(bottomRadius: DS.Space.collapsedBottomCorner)
                .stroke(borderColor, lineWidth: 0.75)
        )
        .onReceive(Timer.publish(every: DS.Motion.blinkFrame, on: .main, in: .common).autoconnect()) { _ in
            guard shouldPulse else { return }
            withAnimation(.easeInOut(duration: DS.Motion.blinkFrame * 0.7)) {
                pulseBright.toggle()
            }
        }
        .onChange(of: status) { newStatus in
            pulseBright = (newStatus == .live)
        }
        .onChange(of: updateState) { _ in
            pulseBright = true
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(accessibilityText))
    }

    @ViewBuilder
    private var appIconWing: some View {
        if let icon = AppIconAsset.image {
            Image(nsImage: icon)
                .resizable()
                .interpolation(.high)
                .frame(width: 18, height: 18)
                .clipShape(RoundedRectangle(cornerRadius: 4.5, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 4.5, style: .continuous)
                        .strokeBorder(Color.white.opacity(0.14), lineWidth: 0.5)
                )
        } else {
            HStack(alignment: .bottom, spacing: 2) {
                RoundedRectangle(cornerRadius: 1, style: .continuous)
                    .fill(DS.Palette.teal.opacity(0.7))
                    .frame(width: 3, height: 6)
                RoundedRectangle(cornerRadius: 1, style: .continuous)
                    .fill(DS.Palette.teal)
                    .frame(width: 3, height: 11)
                RoundedRectangle(cornerRadius: 1, style: .continuous)
                    .fill(DS.Palette.mint)
                    .frame(width: 3, height: 8)
            }
            .frame(width: 18, height: 18)
        }
    }

    @ViewBuilder
    private var rightWing: some View {
        switch updateState {
        case .available(let release):
            Button(action: { onUpdateTap?() }) {
                updateAvailableBadge
                    .frame(width: wingWidth, height: size.height)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { inside in updateHovered = inside }
            .help("Click to download & install \(release.tagName)")
        case .downloading(_, let progress):
            updateDownloadingBadge(progress: progress)
                .frame(width: wingWidth, height: size.height)
                .contentShape(Rectangle())
                .onTapGesture { onTap?() }
        case .installing:
            updateInstallingBadge
                .frame(width: wingWidth, height: size.height)
                .contentShape(Rectangle())
                .onTapGesture { onTap?() }
        case .failed(_, let release) where release != nil:
            Button(action: { onUpdateTap?() }) {
                updateFailedBadge
                    .frame(width: wingWidth, height: size.height)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { inside in updateHovered = inside }
            .help("Retry downloading \(release?.tagName ?? "update")")
        default:
            statusIconBadge
                .frame(width: wingWidth, height: size.height)
                .contentShape(Rectangle())
                .onTapGesture { onTap?() }
        }
    }

    private var updateAvailableBadge: some View {
        let iconOpacity: Double = updateHovered ? 1.0 : (animated ? (pulseBright ? 1.0 : 0.65) : 1.0)
        let ringOpacity: Double = updateHovered ? 0.38 : (animated ? (pulseBright ? 0.28 : 0.14) : 0.24)

        return ZStack {
            Circle()
                .fill(DS.Palette.blue.opacity(ringOpacity))
                .frame(width: 20, height: 20)
                .overlay(
                    Circle()
                        .strokeBorder(DS.Palette.blue.opacity(updateHovered ? 0.85 : 0.55), lineWidth: 0.75)
                )

            Image(systemName: "arrow.down")
                .font(.system(size: 10, weight: .bold))
                .foregroundColor(DS.Palette.blue)
                .opacity(iconOpacity)
        }
        .scaleEffect(updateHovered ? 1.08 : 1.0)
        .animation(.easeOut(duration: 0.12), value: updateHovered)
    }

    private func updateDownloadingBadge(progress: Double) -> some View {
        let clamped = max(0.08, min(1.0, progress))
        return ZStack {
            Circle()
                .stroke(DS.Palette.blue.opacity(0.22), lineWidth: 1.75)
                .frame(width: 19, height: 19)

            Circle()
                .trim(from: 0, to: clamped)
                .stroke(DS.Palette.blue, style: StrokeStyle(lineWidth: 1.75, lineCap: .round))
                .rotationEffect(.degrees(-90))
                .frame(width: 19, height: 19)

            Image(systemName: "arrow.down")
                .font(.system(size: 8.5, weight: .bold))
                .foregroundColor(DS.Palette.blue)
        }
    }

    private var updateInstallingBadge: some View {
        ZStack {
            Circle()
                .fill(DS.Palette.teal.opacity(animated && pulseBright ? 0.26 : 0.14))
                .frame(width: 20, height: 20)
                .overlay(
                    Circle()
                        .strokeBorder(DS.Palette.teal.opacity(0.5), lineWidth: 0.75)
                )

            Image(systemName: "arrow.triangle.2.circlepath")
                .font(.system(size: 9.5, weight: .bold))
                .foregroundColor(DS.Palette.teal)
        }
    }

    private var updateFailedBadge: some View {
        ZStack {
            Circle()
                .fill(DS.Palette.amber.opacity(0.20))
                .frame(width: 20, height: 20)
                .overlay(
                    Circle()
                        .strokeBorder(DS.Palette.amber.opacity(0.5), lineWidth: 0.75)
                )

            Image(systemName: "arrow.down")
                .font(.system(size: 10, weight: .bold))
                .foregroundColor(DS.Palette.amber)
        }
    }

    private var statusIconBadge: some View {
        let iconOpacity: Double = (status == .live && animated) ? (pulseBright ? 1.0 : 0.55) : 1.0
        let ringOpacity: Double = (status == .live && animated) ? (pulseBright ? 0.22 : 0.10) : 0.16

        return ZStack {
            Circle()
                .fill(statusColor.opacity(ringOpacity))
                .frame(width: 20, height: 20)
                .overlay(
                    Circle()
                        .strokeBorder(statusColor.opacity(0.32), lineWidth: 0.5)
                )

            Image(systemName: statusSymbolName)
                .font(.system(size: status == .live ? 10.5 : 10, weight: .semibold))
                .foregroundColor(statusColor)
                .opacity(iconOpacity)
        }
    }
}
