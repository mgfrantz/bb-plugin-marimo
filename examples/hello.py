import marimo

__generated_with = "0.26.1"
app = marimo.App(width="medium")


@app.cell
def _():
    import marimo as mo

    return (mo,)


@app.cell
def _(mo):
    mo.md(
        """
        # Hello from Marimo in BB

        Edit this cell, run it, and switch the pane to **App** mode to see the
        dashboard presentation.
        """
    )
    return


@app.cell
def _(mo):
    slider = mo.ui.slider(1, 10, value=3, label="Pick a number")
    slider
    return (slider,)


@app.cell
def _(mo, slider):
    mo.md(f"**Selected:** {slider.value} — squared: {slider.value ** 2}")
    return


if __name__ == "__main__":
    app.run()
