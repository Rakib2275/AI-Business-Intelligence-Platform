"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
	Activity,
	ArrowUpRight,
	AlertTriangle,
	BarChart3,
	Bot,
	ChevronDown,
	Command,
	Database,
	FileText,
	House,
	LayoutDashboard,
	LogOut,
	MessageSquareText,
	PackagePlus,
	Search,
	ShieldCheck,
	Sparkles,
	TrendingUp,
	UsersRound,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import { useSession } from "@/lib/session";
import { AccountMenu } from "@/components/account-menu";

const navItems = [
	{ label: "Home", href: "/", icon: House },
	{ label: "Dashboard", href: "/dashboard", icon: LayoutDashboard, admin: true },
	{ label: "Sales report", href: "/admin/sales", icon: BarChart3, admin: true },
	{ label: "Seller dashboard", href: "/seller/dashboard", icon: LayoutDashboard, seller: true },
	{ label: "Sales", href: "/seller/sales", icon: BarChart3, seller: true },
	{ label: "Ask your data", href: "/conversations", icon: MessageSquareText, analysis: true },
	{ label: "Forecasting", href: "/forecasting", icon: TrendingUp, analysis: true },
	{ label: "Anomalies", href: "/anomalies", icon: AlertTriangle, analysis: true },
	{ label: "AI reports", href: "/reports", icon: FileText, analysis: true },
	{ label: "Dashboards", href: "/dashboards", icon: BarChart3, analysis: true },
	{ label: "Seller management", href: "/admin/sellers", icon: UsersRound, admin: true },
	{ label: "Add product", href: "/products/new", icon: PackagePlus, admin: true },
	{ label: "Audit trail", href: "/audit", icon: ShieldCheck, admin: true },
];

export function AppShell({ children }: { children: React.ReactNode }) {
	const pathname = usePathname() ?? "";
	const router = useRouter();
	const { user, logout } = useSession();
	const [logoutError, setLogoutError] = useState("");
	const [mobileOpen, setMobileOpen] = useState(false);
	const [searchQuery, setSearchQuery] = useState("");
	const isAdmin = user?.role === "ADMIN" || user?.role === "SUPER_ADMIN";
	const isSeller = user?.role === "SELLER";
	const canAnalyze = isAdmin || isSeller;
	const visibleItems = navItems.filter(
		(item) =>
			(!item.admin || isAdmin) &&
			(!item.seller || isSeller) &&
			(!item.analysis || canAnalyze),
	);
	const initial = user?.name.trim().charAt(0).toUpperCase() || "U";
	const pageName =
		pathname.startsWith("/profile-picture")
			? "Profile picture"
			: pathname === "/profile"
				? "My profile"
				: pathname.startsWith("/admin/sellers")
					? "Seller management"
				: (navItems.find(
						(item) =>
							pathname === item.href ||
							(item.href !== "/" && pathname.startsWith(item.href)),
					)?.label ?? "Workspace");

	const handleLogout = async () => {
		setLogoutError("");
		try {
			await logout();
		} catch {
			setLogoutError("Sign out failed. Please try again.");
		}
	};

	const handleSearch = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		const query = searchQuery.trim();
		if (!query) return;
		router.push(`/?search=${encodeURIComponent(query)}`);
	};

	return (
		<div className="workspace">
			<aside className={`sidebar ${mobileOpen ? "sidebar-open" : ""}`}>
				<Link className="brand" href="/" aria-label="Noviq home">
					<span className="brand-mark">
						<Sparkles size={18} />
					</span>
					<span className="brand-name">
						noviq<span>.</span>
					</span>
				</Link>

				<div className="workspace-switcher">
					<span className="workspace-avatar">A</span>
					<span className="workspace-switch-copy">
						<strong>Acme workspace</strong>
						<small>Business intelligence</small>
					</span>
					<ChevronDown size={15} />
				</div>

				<div className="nav-label">WORKSPACE</div>
				<nav className="main-nav" aria-label="Main navigation">
					{visibleItems.map(({ label, href, icon: Icon }) => (
						<Link
							key={href}
							href={href}
							className={`nav-link ${pathname === href || (href !== "/" && pathname.startsWith(href)) ? "nav-link-active" : ""}`}
							onClick={() => setMobileOpen(false)}
						>
							<Icon size={18} strokeWidth={1.8} />
							<span>{label}</span>
							{href === "/conversations" && (
								<span className="nav-spark">
									<Sparkles size={13} />
								</span>
							)}
						</Link>
					))}
				</nav>

				<div className="sidebar-spacer" />
				{canAnalyze && (
					<div className="sidebar-tip">
						<div className="tip-orbit">
							<Bot size={17} />
						</div>
						<strong>Your data, in context.</strong>
						<p>Ask a follow-up. Noviq remembers what matters.</p>
						<Link href="/conversations">
							Ask AI <ArrowUpRight size={13} />
						</Link>
					</div>
				)}
				<div className="sidebar-footer">
					<Link className="sidebar-profile-link" href="/profile">
						<span className="user-avatar">
							{user?.imageUrl ? (
								<img src={user.imageUrl} alt="" />
							) : (
								initial
							)}
						</span>
						<span className="user-copy">
							<strong>{user?.name}</strong>
							<small>{user?.role?.replaceAll("_", " ")}</small>
						</span>
					</Link>
					<button
						className="icon-button logout-button"
						type="button"
						title="Sign out"
						onClick={handleLogout}
					>
						<LogOut size={17} />
					</button>
				</div>
				{logoutError && <p className="sidebar-error">{logoutError}</p>}
			</aside>

			<div className="main-column">
				<header className="topbar">
					<button
						type="button"
						className="mobile-menu"
						aria-label="Toggle navigation"
						onClick={() => setMobileOpen((open) => !open)}
					>
						<Command size={19} />
					</button>
					<div className="breadcrumb">
						<span>Workspace</span>
						<span className="crumb-slash">/</span>
						<strong>{pageName}</strong>
					</div>
					{isAdmin && (
						<form className="workspace-search" role="search" onSubmit={handleSearch}>
							<Search size={16} aria-hidden="true" />
							<input
								type="search"
								aria-label="Search products"
								placeholder="Search products..."
								value={searchQuery}
								onChange={(event) => setSearchQuery(event.target.value)}
							/>
						</form>
					)}
					<div className="topbar-right">
						<div className="live-indicator">
							<span /> All systems operational
						</div>
						{user && (
							<AccountMenu
								user={user}
								onLogout={() => void handleLogout()}
							/>
						)}
					</div>
				</header>
				<main className="main-content">{children}</main>
				<footer className="app-footer">
					<span>
						<Activity size={13} /> NOVIQ
					</span>
					<span>Contact for: rakib932676@gmail.com | mda457956@gmail.com</span>
					<span>
						Developed by Rakib, Asad, Rasel
					</span>
				</footer>
			</div>
			{mobileOpen && (
				<button
					type="button"
					aria-label="Close navigation"
					className="mobile-scrim"
					onClick={() => setMobileOpen(false)}
				/>
			)}
			{canAnalyze && (
				<button
					type="button"
					className="floating-ask"
					onClick={() => router.push("/conversations")}
				>
					<Sparkles size={17} /> Ask AI
				</button>
			)}
		</div>
	);
}
